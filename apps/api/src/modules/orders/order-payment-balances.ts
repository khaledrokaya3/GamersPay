/** Aggregate before joining so multiple refunds never multiply payments in debt totals. */
export const orderPaymentRefundsSql = `(SELECT payment_id,SUM(amount) AS refundAmount FROM dbo.order_payment_refunds GROUP BY payment_id)`;
