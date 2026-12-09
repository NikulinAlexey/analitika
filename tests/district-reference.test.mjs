import test from 'node:test';
import assert from 'node:assert/strict';
import { districtCandidates } from '../scripts/import-facilities.mjs';

function feature(name) {
  return {
    properties: { name },
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [29, 59], [31, 59], [31, 60.2], [29, 60.2], [29, 59],
      ]],
    },
  };
}

test('принимает городской район СПб с типом adm_div', () => {
  const payload = {
    result: {
      items: [{
        id: '5348634442858506',
        name: 'Приморский',
        type: 'adm_div',
        region_id: '38',
        point: { lon: 30.236583, lat: 60.017974 },
        adm_div: [{ id: '5349042514588559', name: 'Санкт-Петербург', type: 'region' }],
      }],
    },
  };
  assert.deepEqual(
    districtCandidates(payload, feature('Приморский'), { catalogRegionId: '38' }),
    [{ districtId: '5348634442858506', regionId: '38', name: 'Приморский' }],
  );
});

test('нормализует муниципальный округ ЛО и заменяет region_id=0 каталожным ID', () => {
  const payload = {
    result: {
      items: [{
        id: '1267651007479951',
        name: 'Гатчинский муниципальный округ',
        type: 'adm_div',
        region_id: '0',
        point: { lon: 30.101138, lat: 59.498794 },
        adm_div: [{ id: '1267655302447160', name: 'Ленинградская область', type: 'region' }],
      }],
    },
  };
  assert.deepEqual(
    districtCandidates(payload, feature('Гатчинский район'), { catalogRegionId: '213' }),
    [{ districtId: '1267651007479951', regionId: '213', name: 'Гатчинский муниципальный округ' }],
  );
});
