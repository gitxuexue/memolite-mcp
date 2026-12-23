/** Remember only the non-sensitive visual preference. */
import { $ } from "./dom.js";
export function initializeTheme() {
	const selector = $("theme-select"),
		system = matchMedia("(prefers-color-scheme: light)");
	let choice = "system";
	try {
		const raw = localStorage.getItem("memolite-theme");
		if (["system", "light", "dark"].includes(raw)) choice = raw;
	} catch {
		/* Storage may be disabled. */
	}
	const apply = () => {
		const effective = choice === "system" ? (system.matches ? "light" : "dark") : choice;
		const root = document.documentElement;
		root.classList.add("theme-changing");
		root.dataset.theme = effective;
		requestAnimationFrame(() =>
			requestAnimationFrame(() => root.classList.remove("theme-changing")),
		);
		document.querySelector('meta[name="color-scheme"]').content = effective;
		document.querySelector('meta[name="theme-color"]').content =
			effective === "light" ? "#f1f5f7" : "#0b1423";
		selector.value = choice;
	};
	selector.addEventListener("change", () => {
		choice = selector.value;
		try {
			localStorage.setItem("memolite-theme", choice);
		} catch {
			/* no storage */
		}
		apply();
	});
	system.addEventListener("change", apply);
	apply();
}
