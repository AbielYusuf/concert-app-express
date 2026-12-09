import { AppError } from '../utils/app-error.js';
import { generateTicketQr, type TicketQrGenerator } from './ticket.qr.js';
import type { Ticket, TicketPage, TicketRepository } from '../types/ticket.types.js';

export class TicketService {
  constructor(
    private readonly repository: TicketRepository,
    private readonly qrGenerator: TicketQrGenerator = generateTicketQr,
  ) {}

  async list(userId: bigint, page: number, perPage: number): Promise<TicketPage & { page: number; per: number }> {
    if (page < 1 || perPage < 1) throw new AppError('invalid pagination', 400);
    const per = Math.min(perPage, 100);
    const result = await this.repository.list(userId, per, (page - 1) * per);
    return { ...result, page, per };
  }

  async get(userId: bigint, ticketId: bigint): Promise<Ticket> {
    const ticket = await this.repository.get(userId, ticketId);
    if (ticket === null) throw new AppError('ticket not found', 404);
    return ticket;
  }

  async qr(userId: bigint, ticketId: bigint): Promise<Buffer> {
    const ticket = await this.get(userId, ticketId);
    try {
      return await this.qrGenerator(ticket.code);
    } catch {
      throw new AppError('could not generate ticket qr', 500);
    }
  }

  async adminValidate(rawCode: string) {
    const code = rawCode.trim();
    if (!code || code.length > 64) {
      throw new AppError('invalid ticket code', 400);
    }
    if (!this.repository.validateAndCheckIn) {
      throw new AppError('ticket check-in is not supported', 501);
    }
    const result = await this.repository.validateAndCheckIn(code);
    if (result.outcome === 'not_found') {
      throw new AppError('ticket not found', 404);
    }
    return result;
  }
}
