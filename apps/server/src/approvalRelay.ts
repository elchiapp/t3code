// No durable storage or authorization decisions. Each authenticated session gets one
// bounded slot. "Read" access alone cannot advertise or receive device credentials.
export function createApprovalRelay() {
  const slots = new Map<string, { frame: string; expires: number }>();
  return (session: string, frame: string, now: number) => {
    for (const [id, value] of slots) if (value.expires <= now) slots.delete(id);
    if (frame.length > 8192) return [];
    if (!frame) slots.delete(session);
    else if (slots.has(session) || slots.size < 16)
      slots.set(session, { frame, expires: now + 45000 });
    return Array.from(slots)
      .filter(([id]) => id !== session)
      .map(([, value]) => value.frame);
  };
}
export const exchangeApprovalFrames = createApprovalRelay();
