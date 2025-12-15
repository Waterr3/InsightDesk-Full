export type SentimentCounts = {
  positive: number;
  neutral: number;
  negative: number;
};

export function sentimentFromRating(rating: number): keyof SentimentCounts {
  if (rating >= 4) return "positive";
  if (rating === 3) return "neutral";
  return "negative";
}

export function computeSentimentCounts(reviews: Array<{ rating: number }>): SentimentCounts {
  const counts: SentimentCounts = { positive: 0, neutral: 0, negative: 0 };
  for (const r of reviews) {
    const key = sentimentFromRating(r.rating);
    counts[key] += 1;
  }
  return counts;
}

export type MonthlyTrendPoint = {
  key: string; // YYYY-MM (UTC)
  label: string;
  count: number;
  avgRating: number;
  sentiment: SentimentCounts;
};

function monthKeyUtc(date: Date) {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  return `${year}-${String(month).padStart(2, "0")}`;
}

function formatMonthLabel(key: string) {
  const [yearRaw, monthRaw] = key.split("-");
  const year = Number(yearRaw);
  const month = Number(monthRaw);
  const date = new Date(Date.UTC(year, Math.max(0, month - 1), 1));
  return date.toLocaleString(undefined, { month: "short", year: "numeric" });
}

export function computeMonthlyTrend(reviews: Array<{ created_at: string; rating: number }>): MonthlyTrendPoint[] {
  const map = new Map<
    string,
    {
      count: number;
      sum: number;
      sentiment: SentimentCounts;
    }
  >();

  for (const review of reviews) {
    const date = new Date(review.created_at);
    const ts = date.getTime();
    if (Number.isNaN(ts)) continue;

    const key = monthKeyUtc(date);
    const current = map.get(key) ?? { count: 0, sum: 0, sentiment: { positive: 0, neutral: 0, negative: 0 } };

    current.count += 1;
    current.sum += Number.isFinite(review.rating) ? review.rating : 0;
    current.sentiment[sentimentFromRating(review.rating)] += 1;

    map.set(key, current);
  }

  return Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => ({
      key,
      label: formatMonthLabel(key),
      count: value.count,
      avgRating: value.count > 0 ? value.sum / value.count : 0,
      sentiment: value.sentiment,
    }));
}

