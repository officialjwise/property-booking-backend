/** Where a request came from, as far as the request can say. */
export interface RequestOrigin {
  readonly sourceAddress: string | null;
  readonly userAgent: string | null;
}
