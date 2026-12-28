// Temporary athlete-portal preview. A list of owners must never select a tester by accident.
export function isAthletePreviewUser(ownerId: string, refs?: Record<string, unknown>): boolean {
  const tester = (process.env.FAP_MCP_ATHLETE_PREVIEW_USER ?? process.env.FAP_MCP_OWNERS)?.trim();
  return !!tester && tester === ownerId && !!refs?.admin && !!refs.athlete;
}
