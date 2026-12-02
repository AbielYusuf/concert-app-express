import { describe, expect, it } from 'vitest';
import { decimalCents, decimalString } from '../src/types/payment.types.js';
import { money } from '../src/services/order.service.js';

describe('decimal precision boundaries', () => {
  it('parses DECIMAL(12,2) boundaries without floating-point arithmetic', () => {
    expect(decimalCents('0')).toBe(0n);
    expect(decimalCents('0.01')).toBe(1n);
    expect(decimalCents('9999999999.99')).toBe(999999999999n);
  });

  it('rejects negative, over-precision, exponent, and malformed money', () => {
    for (const value of ['-0.01', '1.234', '1e2', '', '.5', '1.']) {
      expect(decimalCents(value)).toBeNull();
    }
  });

  it('trims serialization scale and formats integer cents exactly', () => {
    expect(decimalString('100.00')).toBe('100');
    expect(decimalString('0.10')).toBe('0.1');
    expect(decimalString('9999999999.99')).toBe('9999999999.99');
    expect(money(999999999999n)).toBe('9999999999.99');
    expect(money(1n)).toBe('0.01');
  });
});
