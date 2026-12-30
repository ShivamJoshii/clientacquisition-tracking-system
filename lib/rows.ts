// The database returns at most 1,000 rows per request, so a long date range is read in pages.
export async function allRows<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>) {
  const rows: T[] = []
  for (let from = 0; from < 20_000; from += 1000) {
    const { data, error } = await page(from, from + 999)
    if (error) return { rows, error: error.message }
    const got = (data ?? []) as T[]
    rows.push(...got)
    if (got.length < 1000) break
  }
  return { rows, error: undefined }
}
