import assert from 'node:assert/strict';
import test from 'node:test';
import { useNavigationWorkflowStore } from '../src/state/navigationWorkflowStore.js';

const map = {
  id: 'map-one', revision: 'rev-1', name: 'Map one', status: 'ready',
  frameId: 'map', width: 20, height: 10, resolution: 0.1,
  origin: { x: 0, y: 0, yaw: 0 },
  assets: [{ type: 'grid_json', status: 'ready' }],
};

test('same catalog metadata preserves selected map identity; updates and revision changes propagate', () => {
  const store = useNavigationWorkflowStore;
  store.getState().reset();
  try {
    store.getState().setSelectedMap(map);
    store.getState().setRouteDraft([{ frameId: 'map', x: 1, y: 1, yaw: 0 }]);
    const first = store.getState();
    const firstWaypointId = first.waypoints[0].id;
    store.getState().setSelectedMap(structuredClone(map));
    assert.equal(store.getState(), first);
    assert.equal(store.getState().waypoints[0].id, firstWaypointId);

    store.getState().setSelectedMap({ ...map, name: 'Renamed map' });
    assert.equal(store.getState().selectedMap.name, 'Renamed map');
    assert.equal(store.getState().selectionGeneration, first.selectionGeneration);
    assert.equal(store.getState().waypoints[0].id, firstWaypointId);

    store.getState().setSelectedMap({ ...map, origin: { ...map.origin, x: 2 } });
    assert.equal(store.getState().selectedMap.origin.x, 2);
    assert.equal(store.getState().selectionGeneration, first.selectionGeneration);

    store.getState().setSelectedMap({ ...map, revision: 'rev-2' });
    assert.equal(store.getState().selectedMap.revision, 'rev-2');
    assert.equal(store.getState().selectionGeneration, first.selectionGeneration + 1);
    assert.equal(store.getState().waypoints.length, 0);
  } finally {
    store.getState().reset();
  }
});
