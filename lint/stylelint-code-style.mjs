// ===============================================
// LOCAL STYLELINT PLUGIN: CODE-STYLE RULES
// ===============================================

/*
	Re-implements the formatting rules dropped from the stylelint 16 core
	(string-quotes, color-hex-case, number-leading-zero, number-no-trailing-zeros).
	The rules support autofix (--fix) and are wired into .stylelintrc by a local path:

	"plugins": ["./lint/stylelint-code-style.mjs"]

	Autofix mechanics in stylelint 18: a rule reports a violation together with
	a fixer function (fix.apply) and sets meta.fixable — the engine applies the fix itself.

	stylelint 18 is an ESM-only package, so this plugin is ESM as well (.mjs):
	report is imported directly instead of the legacy require('stylelint').
*/

import report from 'stylelint/lib/utils/report.mjs';


/**
 * Splits the text into "outside string literal" and "inside string literal"
 * segments, so that fixes can be applied to the code only and never
 * touch the contents of strings.
 *
 * @param {string} text - Source text (a CSS declaration value).
 * @returns {{isString: boolean, text: string}[]} Segments in source order;
 *   isString tells whether a segment is a string literal.
 */
const splitByStrings = (text) => {
	const segments = [];
	const pattern = /"([^"\\]|\\.)*"|'([^'\\]|\\.)*'/g;
	let last = 0;
	let match;

	while ((match = pattern.exec(text)) !== null) {
		if (match.index > last) segments.push({ isString: false, text: text.slice(last, match.index) });
		segments.push({ isString: true, text: match[0] });
		last = pattern.lastIndex;
	}

	if (last < text.length) segments.push({ isString: false, text: text.slice(last) });
	return segments;
};

/**
 * Applies fix to the code segments outside string literals.
 * String contents (font names, content, etc.) are left untouched.
 *
 * @param {string} text - Source text (a CSS declaration value).
 * @param {Function} fix - Pure function (string) => string that fixes a code fragment.
 * @returns {string} The fixed text; the original if fix changed nothing.
 */
const mapCodeSegments = (text, fix) => {
	let changed = false;
	const result = splitByStrings(text).map(segment => {
		if (segment.isString) return segment.text;
		const patched = fix(segment.text);
		if (patched !== segment.text) changed = true;
		return patched;
	});

	return changed ? result.join('') : text;
};

/**
 * Applies fixString to string literals (e.g. to their wrapping quotes).
 * url(...) contents are masked beforehand, so quotes inside URLs are never rewritten.
 *
 * @param {string} text - Source text (a CSS declaration value).
 * @param {Function} fixString - Pure function (string) => string that receives
 *   a string literal including its quotes.
 * @returns {string} The fixed text; the original if fixString changed nothing.
 */
const mapStringSegments = (text, fixString) => {
	const urls = [];
	// Mask url(...) so quotes inside links are not rewritten
	const masked = text.replace(/url\([^)]*\)/g, (m) => {
		urls.push(m);
		return `\u0000${urls.length - 1}\u0000`;
	});

	let changed = false;
	const result = splitByStrings(masked).map(segment => {
		if (!segment.isString) return segment.text;
		const patched = fixString(segment.text);
		if (patched !== segment.text) changed = true;
		return patched;
	});

	const restored = (changed ? result.join('') : masked)
		.replace(/\u0000(\d+)\u0000/g, (_, i) => urls[Number(i)]);

	return restored !== text ? restored : text;
};


// -------- Fix functions --------

/**
 * Rewrites the wrapping quotes of a string literal to single quotes:
 * "Roboto" → 'Roboto'. Literals containing apostrophes are left as is.
 *
 * @param {string} string - String literal including its quotes.
 * @returns {string} The literal in single quotes; the original if there is nothing to fix.
 */
const fixQuotesInString = (string) => {
	if (string.startsWith('"') && string.endsWith('"') && !string.slice(1, -1).includes("'")) {
		return `'${string.slice(1, -1)}'`;
	}
	return string;
};

/**
 * Upper-cases hex colors: #00f2c3 → #00F2C3.
 *
 * @param {string} code - Code fragment outside string literals.
 * @returns {string} The fragment with upper-cased hex colors.
 */
const fixHexCase = (code) => code.replace(/#[0-9a-f]*[a-f][0-9a-f]*(?![0-9a-fA-F])/g, hex => hex.toUpperCase());

/**
 * Drops the leading zero of fractional numbers: 0.5 → .5.
 *
 * @param {string} code - Code fragment outside string literals.
 * @returns {string} The fragment without leading zeros.
 */
const fixLeadingZero = (code) => code.replace(/(^|[\s(:,/=\-])0\.([0-9]+)/g, '$1.$2');

/**
 * Drops trailing zeros from numbers: 1.50 → 1.5, 2.0 → 2.
 *
 * @param {string} code - Code fragment outside string literals.
 * @returns {string} The fragment without trailing zeros.
 */
const fixTrailingZeros = (code) => code
	.replace(/([0-9]+)\.([0-9]*[1-9])0+(?![0-9])/g, '$1.$2')
	.replace(/([0-9]+)\.0+(?![0-9])/g, '$1');


// -------- Shared rule factory --------

/**
 * Creates a stylelint rule for a CSS declaration value.
 * The rule walks all declarations and reports a violation whenever
 * transform(value) differs from the original value.
 *
 * @param {string} ruleName - Rule name with prefix (e.g. 'code-style/color-hex-case').
 * @param {string} message - Violation message text.
 * @param {Function} transform - Pure function (value: string) => string returning
 *   the fixed declaration value.
 * @returns {{ruleName: string, rule: Function}} The rule with meta.fixable set,
 *   which enables autofix (--fix).
 */
const makeRule = (ruleName, message, transform) => {
	const rule = () => (root, result) => {
		const checkNode = (node) => {
			const fixed = transform(node.value);
			if (fixed === node.value) return;

			report({
				ruleName,
				result,
				node,
				message: `${message} (${ruleName})`,
				fix: {
					node,
					apply: () => { node.value = fixed; },
				},
			});
		};

		root.walkDecls(checkNode);
	};

	// stylelint reads rule metadata from the rule.meta property
	rule.meta = { fixable: true };

	return { ruleName, rule };
};


export default [
	// Expects single quotes ('Roboto', not "Roboto"); url(...) is not checked
	makeRule(
		'code-style/string-quotes',
		'Expected single quotes',
		(value) => mapStringSegments(value, fixQuotesInString),
	),

	// Expects upper-cased hex colors (#00F2C3, not #00f2c3)
	makeRule(
		'code-style/color-hex-case',
		'Expected uppercase hex color',
		(value) => mapCodeSegments(value, fixHexCase),
	),

	// Expects numbers without a leading zero (.5, not 0.5)
	makeRule(
		'code-style/number-leading-zero',
		'Expected number without leading zero (".5" instead of "0.5")',
		(value) => mapCodeSegments(value, fixLeadingZero),
	),

	// Expects numbers without trailing zeros (1.5, not 1.50; 2, not 2.0)
	makeRule(
		'code-style/number-no-trailing-zeros',
		'Expected number without trailing zeros ("1.5" instead of "1.50")',
		(value) => mapCodeSegments(value, fixTrailingZeros),
	),
];
