/**
 * The language of the CLI: English or Portuguese, from --lang, ESTEIRA_LANG, or the system's locale
 * (LC_ALL, LC_MESSAGES, LANG, then the locale the runtime reports). Anything else is English. Layer: cli
 */
import { en, type Messages } from "./en";
import { pt } from "./pt";

export { en, type Messages } from "./en";

/** The languages the CLI speaks. */
export type Locale = "en" | "pt";

export const LOCALES: readonly Locale[] = ["en", "pt"];

/** The messages of a language. */
export const messages = (locale: Locale): Messages =>
	locale === "pt" ? pt : en;

/** "pt_BR.UTF-8", "pt-PT", "pt" -> pt; "C", "POSIX", "en_US", anything else -> en; undefined when empty. */
export function localeOf(tag: string | undefined): Locale | undefined {
	if (!tag) return undefined;
	const lang = tag
		.trim()
		.toLowerCase()
		.split(/[_.@-]/)[0];
	// "C" and "POSIX" say nothing about the language: look further.
	if (!lang || lang === "c" || lang === "posix") return undefined;
	return lang === "pt" ? "pt" : "en";
}

/**
 * The language to speak: the flag, then ESTEIRA_LANG, then LC_ALL and LC_MESSAGES (set on purpose), then the
 * machine's language (on macOS the system language, which a terminal's LANG often does not follow), then
 * LANG. English when nothing says otherwise.
 */
export function detectLocale(
	flag: string | undefined,
	env: Readonly<Record<string, string | undefined>> = {},
	machine?: string,
): Locale {
	for (const tag of [
		flag,
		env.ESTEIRA_LANG,
		env.LC_ALL,
		env.LC_MESSAGES,
		machine,
		env.LANG,
	]) {
		const locale = localeOf(tag);
		if (locale) return locale;
	}
	return "en";
}
