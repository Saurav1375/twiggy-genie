export function localMealTime(now = new Date()) {
  const hour = Number(
    new Intl.DateTimeFormat("en-IN", {
      hour: "numeric",
      hourCycle: "h23",
      timeZone: "Asia/Kolkata",
    }).format(now),
  );
  return hour < 11
    ? "breakfast"
    : hour < 16
      ? "lunch"
      : hour < 19
        ? "evening snack"
        : "dinner";
}
