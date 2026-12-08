export const today = "(now() AT TIME ZONE 'Asia/Manila')::date";
export const overdueDays = `coalesce(l.final_overdue_days,greatest(coalesce(l.returned_on,${today})-l.due_on,0))`;
export const fineAmount = `coalesce(l.final_fine_centavos,${overdueDays}::bigint*l.daily_fine_centavos)`;

export function decimalPesos(centavos) {
  const amount = BigInt(centavos);
  return (amount/100n)+'.'+String(amount%100n).padStart(2,'0');
}

export const peso = centavos => '₱'+decimalPesos(centavos);
