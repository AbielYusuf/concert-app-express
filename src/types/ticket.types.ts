export type TicketStatus = 'valid' | 'used' | 'cancelled';

export interface TicketEvent {
  id: bigint;
  title: string;
  eventDate: Date;
  location: string;
}

export interface Ticket {
  id: bigint;
  code: string;
  seatLabel?: string;
  status: TicketStatus;
  createdAt: Date;
  categoryName?: string;
  event?: TicketEvent;
  orderCode?: string;
  customerName?: string;
  customerEmail?: string;
}

export type TicketCheckInResult =
  | { outcome: 'not_found' }
  | { outcome: 'checked_in' | 'already_used' | 'cancelled'; ticket: Ticket };

export interface TicketPage {
  items: Ticket[];
  total: number;
}

export interface TicketRepository {
  list(userId: bigint, limit: number, offset: number): Promise<TicketPage>;
  get(userId: bigint, ticketId: bigint): Promise<Ticket | null>;
  validateAndCheckIn?(code: string): Promise<TicketCheckInResult>;
}

export interface TicketIssuer {
  issueWithinTransaction(orderId: bigint, transaction: unknown): Promise<void>;
}

export function publicTicket(ticket: Ticket) {
  return {
    id: Number(ticket.id),
    code: ticket.code,
    ...(ticket.seatLabel === undefined ? {} : { seat_label: ticket.seatLabel }),
    status: ticket.status,
    created_at: ticket.createdAt,
    ...(ticket.categoryName === undefined ? {} : { category_name: ticket.categoryName }),
    ...(ticket.event === undefined
      ? {}
      : {
          event: {
            id: Number(ticket.event.id),
            title: ticket.event.title,
            event_date: ticket.event.eventDate,
            location: ticket.event.location,
          },
        }),
    ...(ticket.orderCode === undefined ? {} : { order_code: ticket.orderCode }),
    ...(ticket.customerName === undefined
      ? {}
      : { customer: { name: ticket.customerName, email: ticket.customerEmail ?? '' } }),
  };
}
