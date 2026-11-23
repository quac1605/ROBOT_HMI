import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import session from 'express-session';
import { Passport } from 'passport';
import { Strategy as LocalStrategy } from 'passport-local';
import { createAuthRouter } from '../src/auth/authRouter.js';
import { createSessionLifecycle } from '../src/auth/sessionLifecycle.js';
import { createNavigationRouter } from '../src/routes/navigationRouter.js';
import { createFilesystemMapCatalog } from '../src/services/filesystemMapCatalog.js';
import { createSelectedMapService } from '../src/services/selectedMapService.js';

const ORIGIN = 'http://hmi.test';
const YAML = 'image: map.pgm\nmode: trinary\nresolution: 0.05\n' +
    'origin: [0, 0, 0]\nnegate: 0\noccupied_thresh: 0.65\nfree_thresh: 0.196\n';

function cookie(response) {
    const value = response.headers.get('set-cookie');
    assert.ok(value, 'the session response must set a cookie');
    return value.split(';', 1)[0];
}

async function expectError(response, status, code) {
    assert.equal(response.status, status);
    assert.equal((await response.json()).error.code, code);
}

async function fixture(t) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'hmi-navigation-http-'));
    const catalog = createFilesystemMapCatalog({ catalogRoot: root });
    const published = [];
    let delivered = true;
    let mappingActive = false;
    let missionActive = false;
    let nextSelection = 0;
    let observation = { connected: true, connectionEpoch: 7, mapSequence: 10,
        mapContentHash: null, odomSequence: 20 };
    const selectedMapService = createSelectedMapService({
        catalog,
        publish: name => { published.push(name); return delivered; },
        getObservation: () => observation,
        newId: () => `selection-${++nextSelection}`,
    });

    const lifecycle = createSessionLifecycle();
    const passport = new Passport();
    passport.use(new LocalStrategy((username, password, done) =>
        done(null, username === 'admin' && password === 'demo-only'
            ? { id: 'admin-1', username } : false)));
    passport.serializeUser((user, done) => done(null, user.id));
    passport.deserializeUser((id, done) =>
        done(null, id === 'admin-1' ? { id, username: 'admin' } : false));

    const app = express();
    app.use('/api', express.json());
    app.use(session({ secret: 'navigation-map-test-session-secret',
        store: new session.MemoryStore(), resave: false, saveUninitialized: false }));
    app.use(passport.initialize());
    app.use(passport.session());
    app.use('/api/auth', createAuthRouter({ config: { APP_ORIGIN: ORIGIN }, passport, lifecycle }));
    app.use('/api', createNavigationRouter({
        lifecycle, selectedMapService,
        mappingService: { getActiveMappingSession: async () =>
            ({ session: mappingActive ? { id: 'mapping-1' } : null }) },
        missionService: { getActiveMission: async () =>
            ({ mission: missionActive ? { id: 'mission-1' } : null }) },
    }));
    app.use((error, _req, res, _next) => res.status(error.status ?? 500).json({
        error: { code: error.code ?? 'INTERNAL_SERVER_ERROR' },
    }));

    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(async () => {
        await new Promise(resolve => server.close(resolve));
        await rm(root, { recursive: true, force: true });
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = (url, options) => fetch(base + url, options);

    async function saveMap(name) {
        const folder = path.join(root, name);
        await mkdir(folder, { recursive: true });
        await writeFile(path.join(folder, 'map.yaml'), YAML);
        await writeFile(path.join(folder, 'map.pgm'), Buffer.from('P5\n1 1\n255\n\0'));
    }

    async function login() {
        const csrfResponse = await request('/api/auth/csrf');
        assert.equal(csrfResponse.status, 200);
        const anonymousCookie = cookie(csrfResponse);
        const { csrfToken } = await csrfResponse.json();
        const loginResponse = await request('/api/auth/login', {
            method: 'POST',
            headers: { origin: ORIGIN, cookie: anonymousCookie, 'x-csrf-token': csrfToken,
                'content-type': 'application/json' },
            body: JSON.stringify({ username: 'admin', password: 'demo-only' }),
        });
        assert.equal(loginResponse.status, 200);
        assert.deepEqual(await loginResponse.json(), {
            user: { id: 'admin-1', username: 'admin' },
        });
        const loggedInCookie = cookie(loginResponse);
        assert.notEqual(loggedInCookie, anonymousCookie, 'login rotates the session');
        return { cookie: loggedInCookie, csrf: loginResponse.headers.get('x-csrf-token') };
    }

    function select(auth, mapId = 'alpha/map.yaml', csrf = auth.csrf) {
        return request('/api/navigation/maps/select', {
            method: 'POST',
            headers: { cookie: auth.cookie, 'x-csrf-token': csrf,
                'content-type': 'application/json' },
            body: JSON.stringify({ mapId }),
        });
    }

    return { root, catalog, published, request, saveMap, login, select,
        setObservation: patch => { observation = { ...observation, ...patch }; },
        setDelivered: value => { delivered = value; },
        setMappingActive: value => { mappingActive = value; },
        setMissionActive: value => { missionActive = value; } };
}

test('map routes keep login, auth and CSRF guards while listing and observing a published choice', async t => {
    const h = await fixture(t);
    await h.saveMap('alpha');
    await expectError(await h.request('/api/navigation/maps'), 401, 'UNAUTHORIZED');
    await expectError(await h.request('/api/navigation/maps/selection/unknown'), 401, 'UNAUTHORIZED');
    await expectError(await h.request('/api/navigation/maps/select', { method: 'POST' }),
        401, 'UNAUTHORIZED');

    const auth = await h.login();
    const sessionBefore = await h.request('/api/auth/session', { headers: { cookie: auth.cookie } });
    assert.equal(sessionBefore.status, 200);
    assert.equal((await sessionBefore.json()).user.username, 'admin');
    await expectError(await h.select(auth, 'alpha/map.yaml', ''), 403, 'CSRF_REJECTED');
    await expectError(await h.select(auth, 'alpha/map.yaml', '0'.repeat(64)),
        403, 'CSRF_REJECTED');
    assert.deepEqual(h.published, []);

    await h.saveMap('zeta');
    const maps = await h.request('/api/navigation/maps', { headers: { cookie: auth.cookie } });
    assert.equal(maps.status, 200);
    assert.match(maps.headers.get('cache-control'), /no-store/);
    assert.deepEqual(await maps.json(), {
        maps: [
            { id: 'alpha/map.yaml', name: 'alpha' },
            { id: 'zeta/map.yaml', name: 'zeta' },
        ], invalidCount: 0,
    });

    const selected = await h.select(auth);
    assert.equal(selected.status, 200);
    assert.deepEqual(await selected.json(), {
        mapId: 'alpha/map.yaml', selectionId: 'selection-1', status: 'sent',
    });
    assert.deepEqual(h.published, ['alpha']);
    const selectionUrl = '/api/navigation/maps/selection/selection-1';
    const pending = await h.request(selectionUrl, { headers: { cookie: auth.cookie } });
    assert.equal(pending.status, 200);
    assert.match(pending.headers.get('cache-control'), /no-store/);
    assert.deepEqual(await pending.json(), {
        mapId: 'alpha/map.yaml', selectionId: 'selection-1', status: 'sent',
        mapObserved: false, mapMatched: false, odomObserved: false, odomSequence: 0,
    });
    const { contentHash } = await h.catalog.resolve('alpha/map.yaml');
    h.setObservation({ mapSequence: 11, mapContentHash: contentHash, odomSequence: 21 });
    const observed = await h.request(selectionUrl, { headers: { cookie: auth.cookie } });
    assert.equal(observed.status, 200);
    assert.deepEqual(await observed.json(), {
        mapId: 'alpha/map.yaml', selectionId: 'selection-1', status: 'observed',
        mapObserved: true, mapMatched: true, odomObserved: true, odomSequence: 21,
    });
    const sessionAfter = await h.request('/api/auth/session', { headers: { cookie: auth.cookie } });
    assert.equal(sessionAfter.status, 200);
    assert.equal((await sessionAfter.json()).user.username, 'admin');

    const logout = await h.request('/api/auth/logout', { method: 'POST',
        headers: { origin: ORIGIN, cookie: auth.cookie, 'x-csrf-token': auth.csrf } });
    assert.equal(logout.status, 204);
    await expectError(await h.request('/api/navigation/maps', {
        headers: { cookie: auth.cookie } }), 401, 'UNAUTHORIZED');
    await expectError(await h.request(selectionUrl, {
        headers: { cookie: auth.cookie } }), 401, 'UNAUTHORIZED');
});

test('map selection rechecks a deleted file and rejects offline or failed ROS delivery', async t => {
    const h = await fixture(t);
    await h.saveMap('alpha');
    const auth = await h.login();
    const listed = await h.request('/api/navigation/maps', { headers: { cookie: auth.cookie } });
    assert.equal(listed.status, 200);
    assert.equal((await listed.json()).maps.length, 1);

    await unlink(path.join(h.root, 'alpha', 'map.yaml'));
    await expectError(await h.select(auth), 404, 'MAP_NOT_FOUND');
    assert.deepEqual(h.published, []);
    await h.saveMap('alpha');
    h.setObservation({ connected: false });
    await expectError(await h.select(auth), 409, 'ROS_UNAVAILABLE');
    assert.deepEqual(h.published, []);
    h.setObservation({ connected: true });
    h.setDelivered(false);
    await expectError(await h.select(auth), 409, 'ROS_UNAVAILABLE');
    assert.deepEqual(h.published, ['alpha']);
    await expectError(await h.request('/api/navigation/maps/selection/selection-1', {
        headers: { cookie: auth.cookie } }), 404, 'MAP_SELECTION_NOT_FOUND');
});

test('delete API requires auth/CSRF, rejects active jobs and invalidates selections without changing login', async t => {
    const h = await fixture(t);
    await h.saveMap('alpha');
    await h.saveMap('keep');
    const remove = (auth, mapId = 'alpha/map.yaml', csrf = auth?.csrf) => h.request('/api/navigation/maps', {
        method: 'DELETE', headers: { ...(auth ? { cookie: auth.cookie, 'x-csrf-token': csrf } : {}),
            'content-type': 'application/json' }, body: JSON.stringify({ mapId }),
    });
    await expectError(await remove(null), 401, 'UNAUTHORIZED');
    const auth = await h.login();
    await expectError(await remove(auth, 'alpha/map.yaml', ''), 403, 'CSRF_REJECTED');
    await expectError(await remove(auth, '../map.yaml'), 400, 'INVALID_MAP_ID');
    h.setMappingActive(true);
    await expectError(await remove(auth), 409, 'MAPPING_ACTIVE_OR_UNKNOWN');
    h.setMappingActive(false);
    h.setMissionActive(true);
    await expectError(await remove(auth), 409, 'MISSION_ACTIVE_OR_UNKNOWN');
    h.setMissionActive(false);
    const { selectionId } = await (await h.select(auth)).json();
    h.setObservation({ connected: false }); // File management does not need ROS.
    const response = await remove(auth);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { mapId: 'alpha/map.yaml', deleted: true });
    assert.deepEqual((await h.catalog.listMaps()).maps, [{ id: 'keep/map.yaml', name: 'keep' }]);
    await expectError(await h.request(`/api/navigation/maps/selection/${selectionId}`, {
        headers: { cookie: auth.cookie },
    }), 404, 'MAP_SELECTION_NOT_FOUND');
    const session = await h.request('/api/auth/session', { headers: { cookie: auth.cookie } });
    assert.equal((await session.json()).user.username, 'admin');
    assert.deepEqual(h.published, ['alpha'], 'deletion sends no robot commands');
    await expectError(await remove(auth), 404, 'MAP_NOT_FOUND');
});

test('invalid requests and active mapping or mission do not publish a map', async t => {
    const h = await fixture(t);
    await h.saveMap('alpha');
    const auth = await h.login();
    const invalid = await h.request('/api/navigation/maps/select', {
        method: 'POST', headers: { cookie: auth.cookie, 'x-csrf-token': auth.csrf,
            'content-type': 'application/json' }, body: JSON.stringify({ mapId: '' }),
    });
    await expectError(invalid, 400, 'VALIDATION_ERROR');
    h.setMappingActive(true);
    await expectError(await h.select(auth), 409, 'MAPPING_ACTIVE_OR_UNKNOWN');
    h.setMappingActive(false);
    h.setMissionActive(true);
    await expectError(await h.select(auth), 409, 'MISSION_ACTIVE_OR_UNKNOWN');
    assert.deepEqual(h.published, []);
});
