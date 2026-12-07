export interface AlertMessage {
  type: string;
  dedupeKey: string;
  payload: Record<string, string | number>;
}

/** In-app alerts are the default. Another class can implement Web Push or Telegram later. */
export interface AlertChannel {
  publish(message: AlertMessage): Promise<void>;
}
