/**
 * Vendor registration: VAT number and bank account checks by the country of the delivery zone.
 *   node --test tests/taxBankValidation.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateVatNumber, validateBankAccount } from '../src/utils/taxBankValidation.js';

test('Poland: NIP with checksum, prefix added; other EU VAT numbers accepted when valid', () => {
    assert.deepEqual(validateVatNumber('526-025-02-74', 'Poland'), { ok: true, value: 'PL5260250274' });
    assert.deepEqual(validateVatNumber('pl 5260250274', 'Poland'), { ok: true, value: 'PL5260250274' });
    assert.match(validateVatNumber('PL1234567890', 'Poland').message, /NIP is not valid/, 'wrong check digit');
    assert.match(validateVatNumber('PL12345', 'Poland').message, /valid PL VAT number/);
    assert.equal(validateVatNumber('DE123456789', 'Poland').ok, true, 'a German company can sell in Poland');
    assert.equal(validateVatNumber('DE12345', 'Poland').ok, false);
    assert.match(validateVatNumber('', 'Poland').message, /required/);
});

test('Germany / France formats', () => {
    assert.deepEqual(validateVatNumber('123456789', 'Germany'), { ok: true, value: 'DE123456789' });
    assert.equal(validateVatNumber('DE1234567890', 'Germany').ok, false);
    assert.deepEqual(validateVatNumber('FR40303265045', 'France'), { ok: true, value: 'FR40303265045' });
});

test('India: GSTIN and a 9–18 digit account', () => {
    assert.deepEqual(validateVatNumber('27aapfu0939f1zv', 'India'), { ok: true, value: '27AAPFU0939F1ZV' });
    assert.match(validateVatNumber('PL5260250274', 'India').message, /GSTIN/);
    assert.deepEqual(validateBankAccount('1234 5678 9012', 'India'), { ok: true, value: '123456789012' });
    assert.equal(validateBankAccount('12345', 'India').ok, false);
});

test('IBAN: length and mod-97 checksum; Polish NRB without PL', () => {
    assert.deepEqual(validateBankAccount('PL61 1090 1014 0000 0712 1981 2874', 'Poland'), { ok: true, value: 'PL61109010140000071219812874' });
    assert.deepEqual(validateBankAccount('61109010140000071219812874', 'Poland'), { ok: true, value: 'PL61109010140000071219812874' });
    assert.equal(validateBankAccount('PL62109010140000071219812874', 'Poland').ok, false, 'one check digit off');
    assert.equal(validateBankAccount('PL6110901014000007121981287', 'Poland').ok, false, 'one digit short');
    assert.equal(validateBankAccount('DE89370400440532013000', 'Poland').ok, true, 'a German IBAN for a Polish vendor');
    assert.equal(validateBankAccount('1234567890', 'Poland').ok, false, 'a bare number is not an IBAN');
    assert.equal(validateBankAccount('FR1420041010050500013M02606', 'France').ok, true);
});
