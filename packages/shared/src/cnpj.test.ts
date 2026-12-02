import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidCnpj, formatCnpj } from './cnpj';
import { companyInputSchema } from './companies';

test('CNPJ válido e inválido', () => {
  assert.equal(isValidCnpj('11.222.333/0001-81'), true);
  assert.equal(isValidCnpj('11222333000182'), false);
  assert.equal(isValidCnpj('00000000000000'), false);
  assert.equal(formatCnpj('11222333000181'), '11.222.333/0001-81');
});

test('validação devolve chaves de tradução', () => {
  const r = companyInputSchema.safeParse({ companyType: 'trucking', legalName: '', cnpj: '11222333000182', uf: 'sao' });
  assert.equal(r.success, false);
  const byField = Object.fromEntries((r as any).error.issues.map((i: any) => [i.path[0], i.message]));
  assert.equal(byField.legalName, 'validation.required');
  assert.equal(byField.cnpj, 'registry.taxIdInvalid');
  assert.equal(byField.uf, 'validation.uf');
});

import { isValidCpf, isValidCnh, isValidPlate, isValidRenavam, normalizePlate, formatPlate } from './br-docs';
import { driverInputSchema } from './drivers';
import { vehicleInputSchema } from './vehicles';

test('CPF, CNH, RENAVAM e placa', () => {
  assert.equal(isValidCpf('529.982.247-25'), true);
  assert.equal(isValidCpf('529.982.247-26'), false);
  assert.equal(isValidCpf('111.111.111-11'), false);
  assert.equal(isValidCnh('02650306461'), true);
  assert.equal(isValidCnh('02650306462'), false);
  assert.equal(isValidRenavam('00639884962'), true);
  assert.equal(isValidRenavam('00639884963'), false);
  assert.equal(normalizePlate('abc-1d23'), 'ABC1D23');
  assert.equal(isValidPlate('ABC1D23'), true);
  assert.equal(isValidPlate('ABC-1234'), true);
  assert.equal(isValidPlate('AB12345'), false);
  assert.equal(formatPlate('abc1234'), 'ABC-1234');
});

test('motorista: brasileiro exige CPF válido; estrangeiro exige documento', () => {
  const base = { fullName: 'João da Silva', phone: '(13) 99999-0000', cnhNumber: '02650306461', cnhCategory: 'E', cnhExpiresOn: '2030-01-01' };
  const br = driverInputSchema.safeParse({ ...base, cpf: '52998224725' });
  assert.equal(br.success, true);
  if (br.success) assert.equal(br.data.idDocumentNumber, '52998224725');
  const noCpf = driverInputSchema.safeParse(base);
  assert.equal(noCpf.success, false);
  const ar = driverInputSchema.safeParse({ ...base, nationality: 'AR', idDocumentType: 'DNI', idDocumentNumber: '30123456', licenseCountry: 'AR', cnhNumber: 'AR-998877' });
  assert.equal(ar.success, true);
});

test('veículo: tipo precisa combinar com tração/reboque', () => {
  assert.equal(vehicleInputSchema.safeParse({ kind: 'vehicle', plate: 'abc1d23', type: 'tractor' }).success, true);
  assert.equal(vehicleInputSchema.safeParse({ kind: 'vehicle', plate: 'abc1d23', type: 'sider' }).success, false);
  assert.equal(vehicleInputSchema.safeParse({ kind: 'trailer', plate: 'abc1d23', type: 'sider' }).success, true);
});
