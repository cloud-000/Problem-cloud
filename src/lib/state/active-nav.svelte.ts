/**
 * Lightweight reactive navigation override for routes that render one section's
 * workflow inside another route path (e.g. timed tests running on `/practice?session=...`).
 */
class ActiveNavState {
    override = $state<string | null>(null);
}

export const activeNavState = new ActiveNavState();
