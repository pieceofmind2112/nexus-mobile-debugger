/** The event-type icon tile, by GA4 event name (decoration; the name beside it carries the meaning). */
import { Icon, type IconName } from "../../components/icons.tsx";
import { eventCategory, type EventCategory } from "./model.ts";

const STYLE: Record<EventCategory, { icon: IconName; cls: string }> = {
  shopping: { icon: "shopping", cls: "bg-cat-shop-bg text-cat-shop" },
  screen: { icon: "screen", cls: "bg-cat-screen-bg text-cat-screen" },
  lifecycle: { icon: "clock", cls: "bg-cat-life-bg text-cat-life" },
  touch: { icon: "touch", cls: "bg-cat-touch-bg text-cat-touch" },
  other: { icon: "pulse", cls: "bg-cat-other-bg text-cat-other" },
};

export function EventIcon({ name, size = "sm" }: { name: string; size?: "sm" | "lg" }) {
  const s = STYLE[eventCategory(name)];
  const box = size === "lg" ? "h-[31px] w-[31px]" : "h-[24px] w-[24px]";
  return (
    <span className={`grid flex-none place-items-center rounded-md ${box} ${s.cls}`} aria-hidden>
      <Icon name={s.icon} size={size === "lg" ? 18 : 14} />
    </span>
  );
}
