import { randomBytes } from 'node:crypto';

export interface TicketIssueItem {
  id: bigint;
  quantity: number;
}

export interface TicketSeed {
  orderItemId: bigint;
  seq: number;
  code: string;
  status: 'valid';
  createdAt: Date;
  updatedAt: Date;
}

export function generateTicketCode(): string {
  return `TCK-${randomBytes(16).toString('hex')}`;
}

export function createTicketSeed(
  item: TicketIssueItem,
  seq: number,
  now: Date,
  codeGenerator: () => string = generateTicketCode,
): TicketSeed {
  return {
    orderItemId: item.id,
    seq,
    code: codeGenerator(),
    status: 'valid',
    createdAt: now,
    updatedAt: now,
  };
}

export function isTicketCodeCollision(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: unknown; errno?: unknown; message?: unknown };
  if (candidate.code !== 'ER_DUP_ENTRY' && candidate.errno !== 1062) return false;
  const message = typeof candidate.message === 'string' ? candidate.message : '';
  if (/uq_tickets_item_seq|order_item_id|\.seq\b/.test(message)) return false;
  return /uq_tickets_code|tickets\.code|["']code["']/.test(message);
}
