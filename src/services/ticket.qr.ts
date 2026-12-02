import QRCode from 'qrcode';

export type TicketQrGenerator = (code: string) => Promise<Buffer>;

export const generateTicketQr: TicketQrGenerator = (code) =>
  QRCode.toBuffer(code, {
    type: 'png',
    width: 256,
    errorCorrectionLevel: 'M',
  });
