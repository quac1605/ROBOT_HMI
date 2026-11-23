import { constants } from 'node:fs';
import { link, lstat, mkdtemp, open, readdir, rename, rm, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { isMap, parseDocument } from 'yaml';
import { hashOccupancyContent } from './mapContentHash.js';

const DEFAULT_MAP_ROOT = '/home/vistar/ket_qua_g3/ban_do';

const MAX_YAML_BYTES = 128 * 1024;
const MAX_IMAGE_BYTES = 512 * 1024 * 1024;
const PGM_HEADER_BYTES = 4096;
const MAX_DIMENSION = 8192;
const MAX_CELLS = 12_000_000;

function catalogError(code, status, cause) {
    return Object.assign(new Error(code, { cause }), { code, status });
}

function isTemporary(name) {
    return name.startsWith('.') || name.endsWith('~') ||
        /(?:\.tmp|\.part|\.partial|\.swp)(?:\.|$)/i.test(name);
}

function isYaml(name) {
    return /\.ya?ml$/i.test(name) && !isTemporary(name);
}

function isMapArtifact(name) {
    return /^(?:map\.pgm|rtabmap\.db)$/i.test(name);
}

function isWhitespace(byte) {
    return byte === 9 || byte === 10 || byte === 11 || byte === 12 ||
        byte === 13 || byte === 32;
}

// Nav2 map_saver in this deployment writes binary P5 PGM. Checking its exact
// raster length excludes files caught between YAML creation and save completion.
async function readPgmInfo(handle) {
    const stat = await handle.stat();
    if (stat.size > MAX_IMAGE_BYTES) return null;
    const header = Buffer.alloc(Math.min(PGM_HEADER_BYTES, stat.size));
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    if (bytesRead < 4) return null;
    let offset = 0;
    function nextToken() {
        while (offset < bytesRead) {
            if (isWhitespace(header[offset])) {
                offset++;
            } else if (header[offset] === 35) {
                while (offset < bytesRead && header[offset] !== 10) offset++;
            } else {
                break;
            }
        }
        const start = offset;
        while (offset < bytesRead && !isWhitespace(header[offset])) offset++;
        // Every header token needs a following separator within the bounded read.
        if (start === offset || offset === bytesRead || offset - start > 16) return null;
        return header.toString('ascii', start, offset);
    }
    if (nextToken() !== 'P5') return null;
    const dimensions = [nextToken(), nextToken(), nextToken()];
    if (dimensions.some(value => !value || !/^[0-9]+$/.test(value))) return null;
    const [width, height, maxValue] = dimensions.map(Number);
    // The robot's MapPublisher reads uint8 pixels and the HMI worker has the
    // same dimension/cell limits. A 16-bit PGM cannot match its /map output.
    if (!Number.isSafeInteger(width) || width < 1 || width > MAX_DIMENSION ||
        !Number.isSafeInteger(height) || height < 1 || height > MAX_DIMENSION ||
        width * height > MAX_CELLS ||
        !Number.isSafeInteger(maxValue) || maxValue < 1 || maxValue > 255) return null;
    const delimiter = header[offset];
    if (!isWhitespace(delimiter)) return null;
    offset++;
    if (delimiter === 13 && header[offset] === 10) offset++;
    const rasterBytes = width * height;
    return offset + rasterBytes === stat.size ?
        { width, height, rasterOffset: offset, rasterBytes } : null;
}

async function hashPgm(handle, pgm, yaml) {
    const image = Buffer.allocUnsafe(pgm.rasterBytes);
    let read = 0;
    while (read < image.length) {
        const result = await handle.read(image, read, image.length - read,
            pgm.rasterOffset + read);
        if (result.bytesRead === 0) return null;
        read += result.bytesRead;
    }
    // Match the robot's MapPublisher: float32 probabilities, trinary thresholds,
    // then reverse PGM rows because OccupancyGrid starts at the bottom.
    const thresholdOccupied = Math.fround(yaml.occupied);
    const thresholdFree = Math.fround(yaml.free);
    const lookup = Buffer.allocUnsafe(256);
    for (let pixel = 0; pixel < lookup.length; pixel++) {
        const probability = Math.fround((yaml.negate ? pixel : 255 - pixel) / 255);
        lookup[pixel] = probability > thresholdOccupied ? 100 :
            probability < thresholdFree ? 0 : 255;
    }
    // Convert and flip in the same buffer. Read both pixels before overwriting;
    // the middle row of an odd-height map is converted exactly once too.
    // This avoids a second raster allocation (12 MB at the supported limit).
    for (let row = 0; row < Math.ceil(pgm.height / 2); row++) {
        const source = row * pgm.width;
        const target = (pgm.height - row - 1) * pgm.width;
        for (let column = 0; column < pgm.width; column++) {
            const top = image[source + column];
            const bottom = image[target + column];
            image[target + column] = lookup[top];
            image[source + column] = lookup[bottom];
        }
    }
    return hashOccupancyContent(image, {
        frameId: 'map', width: pgm.width, height: pgm.height,
        resolution: yaml.resolution,
        origin: { x: yaml.origin[0], y: yaml.origin[1], yaw: 0 },
    });
}

function isWithin(parent, child) {
    const relative = path.relative(parent, child);
    return relative !== '' && relative !== '..' &&
        !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function validId(mapId) {
    if (typeof mapId !== 'string' || mapId.length < 1 || mapId.length > 1024 ||
        mapId.includes('\\') || mapId.includes('\0') || path.posix.isAbsolute(mapId) ||
        !isYaml(path.posix.basename(mapId))) return false;
    const parts = mapId.split('/');
    return (parts.length === 1 || parts.length === 2) && parts.every(part =>
        part.length > 0 && part !== '.' && part !== '..' && !isTemporary(part));
}

function displayName(relativeYaml) {
    const parts = relativeYaml.split('/');
    const stem = path.posix.basename(parts.at(-1), path.posix.extname(parts.at(-1)));
    if (parts.length === 1) return stem;
    return stem.toLowerCase() === 'map' ? parts[0] : `${parts[0]} / ${stem}`;
}

function fileError(error) {
    if (error?.code === 'EACCES' || error?.code === 'EPERM') {
        throw catalogError('MAP_CATALOG_UNAVAILABLE', 503, error);
    }
    throw error;
}

async function inspectRegularFile(filePath, maxBytes = Infinity) {
    let handle;
    try {
        // O_NOFOLLOW rejects a symlink even when it points back into the catalog.
        handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size < 1 || stat.size > maxBytes) {
            await handle.close();
            return null;
        }
        return handle;
    } catch (error) {
        if (handle) await handle.close();
        if (error?.code === 'ENOENT' || error?.code === 'ELOOP' ||
            error?.code === 'ENOTDIR') return null;
        fileError(error);
    }
}

function isValidMapYaml(document) {
    if (document.errors.length > 0 || !isMap(document.contents)) return null;
    let values;
    try {
        values = document.toJS({ maxAliasCount: 0 });
    } catch {
        return null;
    }
    const { image, resolution, origin, occupied_thresh: occupied,
        free_thresh: free } = values;
    if (typeof image !== 'string' || !image.trim() ||
        typeof resolution !== 'number' || !Number.isFinite(resolution) || resolution <= 0 ||
        !Array.isArray(origin) || origin.length !== 3 ||
        origin.some(value => typeof value !== 'number' || !Number.isFinite(value)) ||
        typeof occupied !== 'number' || !Number.isFinite(occupied) || occupied <= 0 || occupied > 1 ||
        typeof free !== 'number' || !Number.isFinite(free) || free < 0 || free >= occupied) return null;
    let negate = values.negate ?? 0;
    if (typeof negate === 'boolean') negate = Number(negate);
    if (typeof negate === 'string' && /^[+-]?\d+$/.test(negate)) negate = Number(negate);
    if (typeof negate !== 'number' || !Number.isFinite(negate)) return null;
    return { image, resolution, origin, occupied, free, negate: Math.trunc(negate) !== 0 };
}

function safeImagePath(yamlPath, image) {
    if (path.posix.isAbsolute(image) || path.win32.isAbsolute(image) ||
        image.includes('\\') || image.includes('\0')) return null;
    const parts = image.split('/');
    if (parts.some(part => part === '' || part === '.' || part === '..' || isTemporary(part))) {
        return null;
    }
    if (path.posix.extname(image).toLowerCase() !== '.pgm') return null;
    const imagePath = path.resolve(path.dirname(yamlPath), ...parts);
    return isWithin(path.dirname(yamlPath), imagePath) ? imagePath : null;
}

/**
 * IDs are backend-relative YAML paths (for example "floor-1/map.yaml").
 * The display name is also the /selected_map payload; paths stay in the backend.
 */
export function createFilesystemMapCatalog({
    catalogRoot = DEFAULT_MAP_ROOT,
} = {}) {
    if (!path.isAbsolute(catalogRoot)) {
        throw new Error('MAP_CATALOG_ROOT_MUST_BE_ABSOLUTE');
    }
    const root = path.resolve(catalogRoot);

    async function readDirectory(directory, isRoot = false) {
        try {
            const stat = await lstat(directory);
            if (!stat.isDirectory() || stat.isSymbolicLink()) {
                throw catalogError('MAP_CATALOG_UNAVAILABLE', 503);
            }
            return await readdir(directory, { withFileTypes: true });
        } catch (error) {
            if (error?.code === 'ENOENT' && isRoot) {
                throw catalogError('MAP_CATALOG_NOT_FOUND', 404, error);
            }
            if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
            if (error?.code === 'MAP_CATALOG_UNAVAILABLE') throw error;
            fileError(error);
        }
    }

    async function inspectMap(relativeYaml, computeHash = false) {
        const yamlPath = path.resolve(root, ...relativeYaml.split('/'));
        if (!isWithin(root, yamlPath)) return false;
        const directory = path.dirname(yamlPath);
        if (directory !== root) {
            const stat = await lstat(directory).catch(error => {
                if (error?.code === 'ENOENT') return null;
                fileError(error);
            });
            if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) return false;
        }
        const handle = await inspectRegularFile(yamlPath, MAX_YAML_BYTES);
        if (!handle) return false;
        let yaml;
        try {
            yaml = await handle.readFile({ encoding: 'utf8' });
        } finally {
            await handle.close();
        }
        let document;
        try {
            document = parseDocument(yaml, { uniqueKeys: true });
        } catch {
            return false;
        }
        const mapYaml = isValidMapYaml(document);
        if (!mapYaml) return false;
        const imagePath = safeImagePath(yamlPath, mapYaml.image);
        if (!imagePath) return false;
        let imageDirectory = path.dirname(yamlPath);
        for (const part of mapYaml.image.split('/').slice(0, -1)) {
            imageDirectory = path.join(imageDirectory, part);
            const stat = await lstat(imageDirectory).catch(error => {
                if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
                fileError(error);
            });
            if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) return false;
        }
        const imageHandle = await inspectRegularFile(imagePath, MAX_IMAGE_BYTES);
        if (!imageHandle) return false;
        try {
            const pgm = await readPgmInfo(imageHandle);
            if (!pgm) return false;
            return computeHash ? await hashPgm(imageHandle, pgm, mapYaml) : { yamlPath, imagePath };
        } finally {
            await imageHandle.close();
        }
    }

    async function listMaps() {
        const rootEntries = await readDirectory(root, true);
        const yamlIds = [];
        let incompleteDirectories = 0;
        let rootHasYaml = false;
        for (const entry of rootEntries) {
            if (isTemporary(entry.name)) continue;
            if (entry.isFile() && isYaml(entry.name)) {
                yamlIds.push(entry.name);
                rootHasYaml = true;
            }
            if (!entry.isDirectory()) continue;
            const children = await readDirectory(path.join(root, entry.name));
            if (!children) continue;
            let hasYaml = false;
            for (const child of children) {
                if (child.isFile() && isYaml(child.name)) {
                    yamlIds.push(`${entry.name}/${child.name}`);
                    hasYaml = true;
                }
            }
            if (!hasYaml && children.some(child =>
                child.isFile() && isMapArtifact(child.name))) incompleteDirectories++;
        }
        if (!rootHasYaml && rootEntries.some(entry =>
            entry.isFile() && isMapArtifact(entry.name))) incompleteDirectories++;
        const maps = [];
        let invalidCount = incompleteDirectories;
        // Bound descriptors and pending YAML/PGM reads. No cache: refresh must
        // observe saves/deletions, and resolve still revalidates before publish.
        let next = 0;
        const workers = Array.from({ length: Math.min(4, yamlIds.length) }, async () => {
            while (next < yamlIds.length) {
                const id = yamlIds[next++];
                if (await inspectMap(id)) maps.push({ id, name: displayName(id) });
                else invalidCount++;
            }
        });
        // Drain open files even if another worker fails with EACCES.
        const results = await Promise.allSettled(workers);
        const failure = results.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
        maps.sort((left, right) =>
            left.name.localeCompare(right.name, 'vi') || left.id.localeCompare(right.id, 'vi'));
        return { maps, invalidCount };
    }

    async function resolve(mapId) {
        if (!validId(mapId)) throw catalogError('INVALID_MAP_ID', 400);
        await readDirectory(root, true);
        const yamlPath = path.resolve(root, ...mapId.split('/'));
        if (!isWithin(root, yamlPath)) throw catalogError('INVALID_MAP_ID', 400);
        const stat = await lstat(yamlPath).catch(error => {
            if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
            fileError(error);
        });
        if (!stat) throw catalogError('MAP_NOT_FOUND', 404);
        if (!stat.isFile() || stat.isSymbolicLink()) {
            throw catalogError('MAP_INVALID', 409);
        }
        const contentHash = await inspectMap(mapId, true);
        if (!contentHash) throw catalogError('MAP_INVALID', 409);
        return {
            id: mapId,
            name: displayName(mapId),
            contentHash,
        };
    }

    async function deleteMap(mapId, assertCurrent = () => {}) {
        if (!validId(mapId)) throw catalogError('INVALID_MAP_ID', 400);
        await readDirectory(root, true);
        const map = await inspectMap(mapId);
        if (!map) {
            const exists = await lstat(path.join(root, mapId)).catch(error => {
                if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
                fileError(error);
            });
            throw catalogError(exists ? 'MAP_INVALID' : 'MAP_NOT_FOUND', exists ? 409 : 404);
        }

        // A robot save owns its whole <name>/ directory when it has a single
        // YAML. Flat catalogs or folders with several YAMLs own only the pair.
        // Read even incomplete YAML references so another map's image survives.
        const yamlIds = [];
        for (const entry of await readDirectory(root, true)) {
            if (entry.isFile() && isYaml(entry.name)) yamlIds.push(entry.name);
            if (entry.isDirectory() && !isTemporary(entry.name)) {
                for (const child of await readDirectory(path.join(root, entry.name)) ?? []) {
                    if (child.isFile() && isYaml(child.name)) yamlIds.push(`${entry.name}/${child.name}`);
                }
            }
        }
        const directory = path.dirname(map.yamlPath);
        let sharedImage = false;
        let externalDirectoryReference = false;
        for (const id of yamlIds.filter(id => id !== mapId)) {
            const yamlPath = path.join(root, id);
            const handle = await inspectRegularFile(yamlPath, MAX_YAML_BYTES);
            if (!handle) continue;
            let image;
            try {
                const document = parseDocument(await handle.readFile('utf8'));
                // Ambiguous neighbors must not be silently destroyed.
                if (document.errors.length) throw catalogError('MAP_DELETE_CONFLICT', 409);
                image = document.get('image');
            } finally { await handle.close(); }
            const imagePath = typeof image === 'string' ? safeImagePath(yamlPath, image) : null;
            if (imagePath === map.imagePath) sharedImage = true;
            if (imagePath && path.dirname(yamlPath) !== directory && isWithin(directory, imagePath)) {
                externalDirectoryReference = true;
            }
        }
        const wholeDirectory = directory !== root && !externalDirectoryReference &&
            yamlIds.filter(id => path.dirname(path.join(root, id)) === directory).length === 1;
        const targets = wholeDirectory ? [directory] :
            [map.yamlPath, ...(!sharedImage ? [map.imagePath] : [])];
        const handles = [];
        let staging;
        const moved = [];
        let committed = false;
        try {
            // Linux/ROS deployment: operate through pinned directory FDs. A
            // concurrent symlink swap cannot redirect deletion outside root.
            const rootHandle = await open(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
            handles.push(rootHandle);
            const rootPath = `/proc/self/fd/${rootHandle.fd}`;
            const sources = [];
            for (const target of targets) {
                const parts = path.relative(root, target).split(path.sep);
                let parent = rootPath;
                for (const part of parts.slice(0, -1)) {
                    const handle = await open(path.join(parent, part),
                        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
                    handles.push(handle);
                    parent = `/proc/self/fd/${handle.fd}`;
                }
                const source = path.join(parent, parts.at(-1));
                const stat = await lstat(source);
                if (stat.isSymbolicLink() || !(wholeDirectory ? stat.isDirectory() : stat.isFile())) {
                    throw catalogError('MAP_DELETE_CONFLICT', 409);
                }
                sources.push({ source, stat });
            }
            assertCurrent();
            staging = await mkdtemp(path.join(rootPath, '.hmi-delete-'));
            for (const [index, { source, stat }] of sources.entries()) {
                const current = await lstat(source);
                if (current.dev !== stat.dev || current.ino !== stat.ino || current.mtimeMs !== stat.mtimeMs) {
                    throw catalogError('MAP_DELETE_CONFLICT', 409);
                }
                assertCurrent();
                const destination = path.join(staging, String(index));
                await rename(source, destination);
                moved.push({ source, destination });
            }
            committed = true;
            await rm(staging, { recursive: true });
            staging = null;
            return { mapId, deleted: true };
        } catch (error) {
            // File-pair moves can fail halfway (permissions, mount boundary).
            // Restore without overwriting any newer save at the original name.
            if (!committed) {
                for (const { source, destination } of moved.reverse()) {
                    await link(destination, source).then(() => unlink(destination)).catch(() => {});
                }
                if (staging) await rmdir(staging).catch(() => {});
            }
            if (error.status) throw error;
            if (['EACCES', 'EPERM', 'EROFS'].includes(error.code)) {
                throw catalogError('MAP_DELETE_FORBIDDEN', 403, error);
            }
            throw catalogError('MAP_DELETE_FAILED', 503, error);
        } finally {
            await Promise.all(handles.map(handle => handle.close()));
        }
    }

    return { listMaps, resolve, deleteMap };
}
