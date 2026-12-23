// The public types supply the values and applicable nodes. Document how
// each setting maps to the web and what the engines actually render here.
const attributes = {
	id: {
		example: "'intro'",
		note: 'Give the destination a unique, nonempty ID without whitespace or a leading #. Links target the first fragment of a split box. Set id to null on a heading to exclude it from automatic contents. Repeating headers and footers cannot define IDs.',
		mdn: 'Global_attributes/id',
	},
	href: {
		example: "'#intro'",
		note: 'Link to an ID with #intro or use an absolute URL. Relative paths are not supported. The entire box is clickable, including padding and borders. On a rich text run, only the linked text is clickable. Link requires href.',
		mdn: 'Elements/a#href',
		status: 'Partial',
	},
	alt: {
		example: "'Sales by month'",
		note: 'Typst adds alternative text to the tagged PDF. For PDF/UA-1, supply a description or an empty string for decorative images. jsPDF accepts the setting but produces untagged PDFs.',
		mdn: 'Elements/img#alt',
		status: ['Unsupported', 'Supported'],
		playground: 'image-max-fit',
	},
	lang: {
		example: "'en-GB'",
		note: 'Use a BCP 47 language tag for document metadata and hyphenation. A node can override the language for its own text. Available hyphenation dictionaries depend on the engine.',
		mdn: 'Global_attributes/lang',
		status: 'Partial',
	},
	colSpan: {
		example: 2,
		note: 'A cell occupies one column by default. Set colSpan to span adjacent columns in the same Grid or Table row. Rows must be complete.',
		mdn: 'Elements/td#colspan',
		playground: 'low-water',
	},
};
const sides = ['Top', 'Right', 'Bottom', 'Left'];
const groups = {
	'HTML attributes': attributes,
	Sizing: {
		width: [
			180,
			'Includes padding and borders. Text and headings fit content; ordinary blocks fill the available width. Images default to 100 pt per axis unless capped.',
		],
		maxWidth: [
			"'50%'",
			'Defaults to the page content width. Percentages use the parent’s inner width before gaps.',
		],
		height: [
			120,
			'Sizes to content unless fixed. Images also accept auto. No percentages.',
		],
		minHeight: [24, 'No minimum by default. Use an absolute length.'],
		maxHeight: [
			180,
			'No cap by default. Limits image size without forcing a fixed height.',
		],
		minWidth: [null, 'Use a fixed width or a flex basis to reserve space.'],
		boxSizing: [
			null,
			'Both engines always use border-box. Width and height include padding and borders, but exclude margins. There is no boxSizing setting.',
			'Partial',
			'border-box',
		],
	},
	Spacing: {
		padding: [
			"'4pt 8pt'",
			'One, two or four lengths, as a string or tuple. Defaults to zero on ordinary boxes.',
		],
		...Object.fromEntries(
			sides.map((side) => [
				`padding${side}`,
				[
					8,
					'Overrides padding on this side. Cells and lists can inherit defaults.',
					'Supported',
				],
			]),
		),
		margin: [
			"'12pt 24pt'",
			'Page margins default to 36 pt. Use one, two or four lengths. Nodes only expose vertical margins.',
		],
		marginTop: [
			12,
			'Usually zero. Adjacent vertical margins collapse and disappear at page edges. Auto shares free space in fixed-height columns.',
		],
		marginBottom: [
			8,
			'Usually zero. Vertical flow uses the larger adjacent margin and omits it at page end.',
		],
		marginLeft: [
			24,
			'Overrides the left page margin. Use padding for a node inset.',
		],
		marginRight: [
			24,
			'Overrides the right page margin. Use padding for a node inset.',
		],
		gap: [
			8,
			'Defaults to zero between tracks. Use one length or a row and column pair on rows and grids.',
		],
		rowGap: [
			8,
			'Overrides gap between rows. On Column and Page, choose gap or rowGap, never both.',
		],
		columnGap: [
			12,
			'Overrides gap between columns. Defaults to zero.',
			'Supported',
		],
	},
	'Flexbox and alignment': {
		flex: [
			1,
			'A growth weight with a zero basis. No shrinking or multi-value shorthand.',
		],
		flexGrow: [
			2,
			'Overrides flex. Auto-width row children share remaining space by default.',
			'Supported',
		],
		flexBasis: [
			"'40%'",
			'Starts from the item size or zero with flex. A percentage needs a definite main-axis size.',
		],
		flexWrap: [
			"'wrap'",
			'Rows default to nowrap. Set a nonzero basis on flexible items to trigger wrapping.',
		],
		justifyContent: [
			"'center'",
			'Defaults to space-between in rows and start in columns.',
		],
		alignItems: [
			"'center'",
			'Defaults to stretch in rows and start in columns and grids.',
		],
		alignSelf: [
			"'end'",
			'Defaults to auto, which follows the parent’s cross-axis alignment.',
		],
		alignContent: [
			"'center'",
			'Aligns text across its reading direction. Defaults to start, or center for sideways text.',
		],
		flexShrink: [
			null,
			'Items never shrink to fit. Allow wrapping or reduce the basis.',
		],
		flexDirection: [null, 'Choose Row or Column for the layout direction.'],
		display: [null, 'Choose a Row, Column or Grid node instead.'],
	},
	'Grids and tables': {
		gridTemplateColumns: [
			"'1fr 80pt'",
			'Required on Grid and Table. Use lengths or positive fr weights totaling at least 1fr.',
		],
		gridTemplateRows: [
			"'24pt auto'",
			'Rows size automatically by default. Give one length or auto per row.',
		],
		emptyCells: [
			"'hide'",
			'Defaults to show. Hide omits borders without changing layout.',
			'Supported',
		],
	},
	Typography: {
		fontFamily: [
			"'Source Sans 3'",
			'One family or alias. Source Sans 3 is the fallback. jsPDF requires static TrueType files; Typst also accepts variable fonts.',
		],
		fontSize: [
			14,
			'Body text defaults to 12 pt. Headings scale with the body size.',
			'Supported',
		],
		fontWeight: [
			"'bold'",
			'Normal for body text and bold for headings. No numeric weights.',
		],
		fontStyle: [
			"'italic'",
			'Defaults to normal. Register a matching italic face for custom fonts.',
		],
		lineHeight: [
			1.4,
			'Defaults to 1.4. Use a finite, unitless number of at least 1. Each normal line occupies fontSize × lineHeight. Tight lines can overlap. CSS lengths, percentages and normal are not supported.',
		],
		textBox: [
			"'trim-both cap alphabetic'",
			'Defaults to normal. Combine textBoxTrim and textBoxEdge in either order. An edge alone implies trim-both. Explicit longhands override the shorthand. Trimming preserves baseline spacing.',
		],
		textBoxTrim: [
			"'trim-both'",
			'Defaults to none. Trim the top of the first line, the bottom of the last line or both. A node can override the renderer’s trim without changing the edge.',
			'Supported',
		],
		textBoxEdge: [
			"'cap alphabetic'",
			'Defaults to auto (ascender and descender). Choose text, cap or ex above and text or alphabetic below. Setting an edge alone does not enable trimming. Accents and descenders can extend beyond the box.',
		],
		color: [
			"'#24583c'",
			'Black for ordinary text. Use a hex string or an RGB or RGBA tuple.',
		],
		textAlign: [
			"'center'",
			'Defaults to left. Use a wider box to see alignment on short text.',
		],
		writingMode: [
			"'sideways-lr'",
			'Defaults to horizontal-tb. Sideways text stays on one page.',
		],
		textDecorationLine: [
			"'underline'",
			'Use none, underline, line-through or both lines. Plain runs have no decoration.',
		],
		textDecorationThickness: [
			1,
			'An absolute length. Omit for automatic stroke thickness.',
		],
		letterSpacing: [
			"'0.5pt'",
			'Extra space between letters. Negative lengths tighten the spacing.',
		],
		whiteSpace: [
			"'nowrap'",
			'Defaults to normal. Both modes preserve explicit line breaks.',
		],
		textTransform: [
			"'uppercase'",
			'Use none, uppercase, lowercase or capitalize before measuring text.',
		],
		lineClamp: [
			2,
			"Maximum visible lines. Adds an ellipsis on truncation unless textOverflow is 'clip'.",
		],
		textOverflow: [
			"'ellipsis'",
			'Clip or add an ellipsis at a fixed height, line limit or nowrap width. Does not disable wrapping.',
		],
	},
	'Borders and backgrounds': {
		backgroundColor: [
			"'#eef2fc'",
			'No fill on ordinary boxes. Use hex or an RGB or RGBA tuple.',
		],
		backgroundImage: [
			"'paper.png'",
			'Supply a raster image source without CSS url(). Boxes and pages tile the image at its intrinsic size by default.',
		],
		backgroundSize: [
			"'cover'",
			'Use auto, contain, cover or a width and optional height. Defaults to auto.',
		],
		backgroundPosition: [
			"'center bottom'",
			'Align the image inside the padding box. Defaults to 0% 0%.',
		],
		backgroundPositionX: [
			"'25%'",
			'Override horizontal alignment with a keyword, length or percentage.',
		],
		backgroundPositionY: [
			"'top'",
			'Override vertical alignment with a keyword, length or percentage.',
		],
		backgroundRepeat: [
			"'no-repeat'",
			'Use repeat (default), repeat-x, repeat-y or no-repeat.',
		],
		border: [
			"'1pt solid #555'",
			'No border by default. Specify a length, solid and a hex color, or none.',
		],
		borderWidth: [
			2,
			'Defaults to 1 pt for solid borders. Overrides the shorthand width.',
		],
		borderColor: [
			"'#24583c'",
			'Defaults to black. Overrides the shorthand color.',
		],
		borderStyle: [
			"'solid'",
			'Only solid draws a border. Omit both style and shorthand for no border.',
		],
		...Object.fromEntries(
			sides.map((side) => [
				`border${side}`,
				[
					"'2pt solid #555'",
					'Overrides the global border on this side. Use none to remove it.',
				],
			]),
		),
		borderRadius: [
			8,
			'Defaults to zero. One, two or four lengths round the fill and border without clipping content.',
		],
		...Object.fromEntries(
			['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'].map((corner) => [
				`border${corner}Radius`,
				[
					6,
					'Overrides the shared radius for this corner. Does not clip content.',
				],
			]),
		),
		boxShadow: [null, 'Use a border or background to separate boxes.'],
	},
	Images: {
		objectFit: [
			"'contain'",
			'Defaults to fill, or contain for flexible images. Cover crops the excess.',
			'Supported',
		],
		objectPosition: [
			"'center top'",
			'Defaults to center. Use keywords or percentages, not offsets in points.',
		],
	},
	'Page flow': {
		breakInside: [
			"'avoid'",
			'Defaults to auto for rows, columns and horizontal text. Headings stay together by default.',
		],
		breakAfter: [
			"'avoid'",
			'Defaults to auto, or avoid for headings. Use PageBreak for a forced break.',
		],
		breakBefore: [null, 'Insert a PageBreak node before the content.'],
		position: [
			null,
			'Use the renderer’s header and footer for repeated page decorations.',
		],
		overflow: [
			null,
			'Oversized boxes can fail layout. Use objectFit to crop images.',
		],
	},
};

export const properties = new Set(Object.values(groups).flatMap(Object.keys));

function cssProperty([
	example,
	note,
	status = example === null ? 'Unsupported' : 'Partial',
	label,
]) {
	return { example, note, status, label };
}

function propertyRow(name, field, entries, playground) {
	const { example, note, status = 'Supported', label, mdn } = field;
	const feature = mdn
		? name.toLowerCase()
		: name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
	const path = mdn ? `HTML/Reference/${mdn}` : `CSS/${feature}`;
	const badges = ['jsPDF', 'Typst']
		.map((engine, i) => {
			const level = Array.isArray(status) ? status[i] : status;
			return `<b role="img" data-status="${level}" aria-label="${engine}: ${label ? `${level} (${label})` : level}">${label ?? level}</b>`;
		})
		.join('');
	const nodes = entries.filter((entry) => entry.styles.has(name));
	if (Boolean(nodes.length) !== (example !== null))
		throw new Error(`Check web support for ${name}`);
	// Refer to the adjacent longhands instead of listing every permutation.
	const types = Object.groupBy(nodes, (entry) =>
		name === 'textBox'
			? 'normal | text-box-trim || text-box-edge'
			: entry.styles.get(name),
	);
	const values = Object.entries(types)
		.map(([type, entries]) => {
			const links = entries.map(
				({ name }) =>
					`<a href="./reference.md#${name.toLowerCase()}">${name}</a>`,
			);
			return `<p><code>${type.replaceAll('<', '&lt;')}</code><br>${links.join(', ')}</p>`;
		})
		.join('');
	const setting = nodes.length ? `${name}: ${example}` : '';
	return `<details id="${feature}" data-nodes="${nodes.map((node) => node.name).join(' ')}" data-search="${mdn ? 'html' : 'css'} ${name.toLowerCase()}">
<summary><span class="property">${feature}</span>${badges}<small>${setting}</small></summary>
<div class="property-info"><p>${note}</p>${values}${setting ? `<pre><code>{ ${setting} }</code></pre>` : ''}
<a href="https://developer.mozilla.org/en-US/docs/Web/${path}">MDN: ${feature}</a> · <a href="./playground.html?example=${field.playground ?? playground}">Open Playground</a></div>
</details>`;
}

export function webSupport(entries) {
	const options = entries
		.filter((entry) => entry.styles.size)
		.map(({ name }) => `<option>${name}</option>`);
	const sections = Object.entries(groups).map(([title, fields]) => {
		const playground =
			title === 'Images'
				? 'image-max-fit'
				: title === 'Typography' || fields === attributes
					? 'typography'
					: 'basic-layout';
		return `<section><header><strong>${title}</strong><span>jsPDF</span><span>Typst</span><span>Example</span></header>
${Object.entries(fields)
	.map(([name, field]) =>
		propertyRow(
			name,
			fields === attributes ? field : cssProperty(field),
			entries,
			name === 'lineHeight' || name.startsWith('textBox')
				? 'line-height'
				: playground,
		),
	)
	.join('\n')}</section>`;
	});
	return `<div class="compat">
<form hidden><input type="search" aria-label="Search HTML attributes and CSS properties" placeholder="Search href, font-size, fontSize…">
<select aria-label="Node or type" name="node"><option value="">All nodes</option>${options.join('')}</select>
<select aria-label="Support" name="support"><option value="">All levels</option><option>Supported</option><option>Partial</option><option>Unsupported</option></select>
<button type="button">Reset</button></form>
<output></output>
${sections.join('\n')}
</div>`;
}
