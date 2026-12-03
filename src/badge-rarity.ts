// How many typists hold each badge, fetched once per page and shown on the badge cards.

type Rarity = { totalProfiles: number; rarity: Record<string, number> };

let request: Promise<Record<string, number>> | null = null;

function loadRarity(): Promise<Record<string, number>> {
  request ??= fetch("/api/badges/rarity")
    .then(async (response) => (response.ok ? ((await response.json()) as Rarity).rarity : {}))
    .catch(() => ({}));
  return request;
}

/** "2.4% of typists"; a share that rounds to nothing still reads as a share. */
export function rarityText(percent: number): string {
  return percent < 0.1 ? "under 0.1% of typists" : `${percent}% of typists`;
}

/** Adds the share to every card under `root` the server knows; while there are too few profiles it knows none. */
export async function showBadgeRarity(root: HTMLElement): Promise<void> {
  const rarity = await loadRarity();
  for (const card of root.querySelectorAll<HTMLElement>(".badge-card[data-badge]")) {
    const id = card.dataset.badge!;
    const line = card.querySelector(".badge-copy small");
    if (!line || !Object.hasOwn(rarity, id) || card.querySelector(".badge-rarity")) continue;
    const share = document.createElement("span");
    share.className = "badge-rarity";
    share.textContent = ` · ${rarityText(rarity[id]!)}`;
    line.append(share);
  }
}
