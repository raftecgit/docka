import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeCeu, isVinCheckDigitValid, laneFits, normalizeVin, roroVehicleSchema, vinCheckDigit, vinProblem } from './roro';

test('VIN: dígito verificador ISO 3779', () => {
  assert.equal(isVinCheckDigitValid('1M8GDM9AXKP042788'), true); // exemplo clássico (X)
  assert.equal(isVinCheckDigitValid('11111111111111111'), true);
  assert.equal(vinCheckDigit('1M8GDM9A0KP042788'), 'X');
  assert.equal(vinProblem('1M8GDM9A1KP042788'), 'checkDigit');
  assert.equal(vinProblem('1M8GDM9A1KP042788', false), null);
  assert.equal(vinProblem('1M8GDM9AXKP04278'), 'format');
  assert.equal(vinProblem('IM8GDM9AXKP042788'), 'format'); // I não é permitido
  assert.equal(normalizeVin(' 1m8-gdm9axkp 042788 '), '1M8GDM9AXKP042788');
});

test('CEU pela área frente ao RT43 e padrão do tipo', () => {
  assert.equal(computeCeu('car', 4.125, 1.55), 1);
  assert.equal(computeCeu('car', 4.7, 1.8), 1.32);
  assert.equal(computeCeu('truck'), 4);
});

test('faixa: CEU e metros lineares com folga', () => {
  const lane = { ceuCapacity: 10, lengthM: 30, usedCeu: 8.8, usedM: 20 };
  assert.equal(laneFits(lane, { ceu: 1.3, lengthM: 4.5 }), 'ceu');
  assert.equal(laneFits({ ...lane, usedCeu: 0, usedM: 26 }, { ceu: 1, lengthM: 4 }), 'length');
  assert.equal(laneFits({ ...lane, usedCeu: 0, usedM: 25 }, { ceu: 1, lengthM: 4.5 }), 'ok');
});

test('entrada do veículo', () => {
  const base = { facilityId: '11111111-1111-1111-1111-111111111111', unitType: 'car', flow: 'export' };
  const bad = roroVehicleSchema.safeParse({ ...base, vin: 'ABC' });
  assert.equal(bad.success, false);
  assert.equal((bad as any).error.issues[0].message, 'roro.errors.vinFormat');
  const tmp = roroVehicleSchema.safeParse({ ...base, vin: 'MAQ-0001', tempId: true });
  assert.equal(tmp.success, true);
  const ok = roroVehicleSchema.parse({ ...base, vin: '1m8gdm9axkp042788', lengthM: '4,5' });
  assert.equal(ok.vin, '1M8GDM9AXKP042788');
  assert.equal(ok.lengthM, 4.5);
});
