<script lang="ts">
  import { DRONE_ARMS, DRONE_BODY, DRONE_ROTORS, DRONE_ROTOR_R } from '../lib/droneIcon'
  let { size = 22 }: { size?: number } = $props()
</script>

<svg data-testid="drone-icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"
  fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
  {#each DRONE_ARMS as a, i (i)}<line x1={a.x1} y1={a.y1} x2={a.x2} y2={a.y2} />{/each}
  {#each DRONE_ROTORS as r, i (i)}<circle cx={r.x} cy={r.y} r={DRONE_ROTOR_R} />{/each}
  <rect x={DRONE_BODY.x} y={DRONE_BODY.y} width={DRONE_BODY.size} height={DRONE_BODY.size}
    rx={DRONE_BODY.r} fill="currentColor" stroke="none" />
</svg>

<style>
  svg { vertical-align: -4px; flex: none; }
</style>
