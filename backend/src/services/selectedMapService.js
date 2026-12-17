/** Publish a filesystem catalog choice and track fresh ROS evidence after it. */
import { randomUUID } from 'node:crypto';

const problem = (code, status) => Object.assign(new Error(code), { code, status });
const MAX_SELECTIONS = 32;

export function createSelectedMapService({ catalog, prepare = () => true,
    publish, getObservation, newId = randomUUID }) {
    const selections = new Map();
    let latestId = null;
    let mutation = Promise.resolve();
    let pendingMapChanges = 0;

    // Selection must not publish a file being removed by another browser.
    function serialize(work) {
        const result = mutation.then(work);
        mutation = result.catch(() => {});
        return result;
    }

    function changeMap(work) {
        pendingMapChanges++;
        return serialize(work).finally(() => { pendingMapChanges--; });
    }

    async function select(mapId, assertCurrent = () => {}) {
        // Resolve immediately before publishing: a map may have been deleted or
        // replaced since the browser loaded the catalog.
        const map = await catalog.resolve(mapId);
        if (!/^[a-f0-9]{64}$/.test(map.contentHash)) throw problem('MAP_INVALID', 409);
        assertCurrent();
        const before = getObservation();
        if (!before?.connected) throw problem('ROS_UNAVAILABLE', 409);
        if (prepare() !== true) throw problem('ROS_UNAVAILABLE', 409);
        let delivered = false;
        // Publish the catalog label shown by NavigationPage, preserving its
        // Unicode/case/spacing. The browser still supplies only a checked ID.
        try { delivered = publish(map.name) === true; }
        catch { /* A closed rosbridge socket can throw during send. */ }
        if (!delivered) throw problem('ROS_UNAVAILABLE', 409);

        const selectionId = newId();
        selections.set(selectionId, {
            mapId: map.id,
            contentHash: map.contentHash,
            connectionEpoch: before.connectionEpoch,
            mapSequence: before.mapSequence,
            odomSequence: before.odomSequence,
        });
        latestId = selectionId;
        while (selections.size > MAX_SELECTIONS) selections.delete(selections.keys().next().value);
        return { mapId: map.id, selectionId, status: 'sent' };
    }

    function getSelection(selectionId) {
        const selection = selections.get(selectionId);
        if (!selection) throw problem('MAP_SELECTION_NOT_FOUND', 404);
        const observation = getObservation();
        const current = latestId === selectionId;
        const sameConnection = current && observation?.connected === true &&
            observation.connectionEpoch === selection.connectionEpoch;
        const mapObserved = sameConnection && observation.mapSequence > selection.mapSequence;
        const mapMatched = mapObserved && observation.mapContentHash === selection.contentHash;
        const odomObserved = sameConnection && observation.odomSequence > selection.odomSequence;
        return {
            mapId: selection.mapId,
            selectionId,
            status: !current ? 'superseded' : !sameConnection ? 'interrupted' :
                mapMatched && odomObserved ? 'observed' : 'sent',
            mapObserved: Boolean(mapObserved),
            mapMatched: Boolean(mapMatched),
            ...(mapMatched && { revision: observation.revision }),
            odomObserved: Boolean(odomObserved),
            odomSequence: odomObserved ? selection.odomSequence + 1 : 0,
        };
    }

    // Only a live selection can resolve a client view to a durable catalog hash.
    function currentMap({ mapId, selectionId, revision }, requireOdom = false) {
        if (pendingMapChanges) throw problem('MAP_CONTEXT_MISMATCH', 409);
        const view = getSelection(selectionId);
        if (view.status === 'interrupted') throw problem('ROS_UNAVAILABLE', 409);
        if (view.mapId !== mapId || !view.mapMatched || view.revision !== revision) {
            throw problem('MAP_CONTEXT_MISMATCH', 409);
        }
        if (requireOdom && !view.odomObserved) throw problem('ROS_UNAVAILABLE', 409);
        return selections.get(selectionId).contentHash;
    }

    async function verifyCatalog(scope) {
        const contentHash = currentMap(scope);
        const file = await catalog.resolve(scope.mapId);
        if (file.contentHash !== contentHash) throw problem('MAP_CONTEXT_MISMATCH', 409);
        currentMap(scope);
    }

    async function deleteMap(mapId, assertCurrent) {
        assertCurrent();
        try {
            return await catalog.deleteMap(mapId, assertCurrent);
        } finally {
            // A failed cleanup may already have removed the catalog entry.
            // Every browser must stop treating the old observation as current.
            for (const [id, selection] of selections) {
                if (selection.mapId !== mapId) continue;
                selections.delete(id);
                if (latestId === id) latestId = null;
            }
        }
    }

    return {
        listMaps: () => catalog.listMaps(), getSelection, currentMap, verifyCatalog,
        withMapMutation: serialize,
        select: (mapId, assertCurrent = () => {}) => changeMap(() => select(mapId, assertCurrent)),
        deleteMap: (mapId, assertCurrent = () => {}) => changeMap(() => deleteMap(mapId, assertCurrent)),
    };
}
