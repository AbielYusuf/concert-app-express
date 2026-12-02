export interface QRISPaymentData {
  providerReference: string | null;
  providerQrData: string | null;
  providerExpiresAt: Date | null;
}

export interface QRISProvider {
  readonly configured: boolean;
  create(orderId: bigint, amount: string): Promise<QRISPaymentData>;
}
