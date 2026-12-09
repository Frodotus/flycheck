/** A tapped map symbol: a plane, an obstacle or an airfield, with its layer properties. */
export type MapItem = { kind: 'aircraft' | 'obstacle' | 'aerodrome'; props: Record<string, unknown> }
