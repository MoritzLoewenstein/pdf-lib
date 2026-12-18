const form = document.querySelector('.compat form');
const search = form.querySelector('input');
const { node, support } = form.elements;
const rows = document.querySelectorAll('.compat details');
const count = document.querySelector('.compat output');

function filter() {
	const query = search.value.toLowerCase().replace(/[-\s]/g, '');
	// Short attribute names like id also occur in width and grid.
	const exact = query ? document.getElementById(query) : null;
	const attribute = exact?.dataset.search?.startsWith('html ');
	let matches = 0;
	for (const row of rows) {
		row.hidden =
			(attribute ? row !== exact : !row.dataset.search.includes(query)) ||
			(node.value && !row.dataset.nodes.split(' ').includes(node.value)) ||
			(support.value &&
				!row.querySelector(`b[data-status="${support.value}"]`));
		if (!row.hidden) matches++;
	}
	for (const section of document.querySelectorAll('.compat section')) {
		section.hidden = !section.querySelector('details:not([hidden])');
	}
	count.textContent = matches
		? `${matches} of ${rows.length} features`
		: 'No matching features. Try another name or reset the filters.';
}

function selectNode() {
	node.value = location.hash.slice(1);
	if (!node.value) node.value = '';
	filter();
}

form.hidden = false;
form.addEventListener('submit', (event) => event.preventDefault());
search.addEventListener('input', filter);
support.addEventListener('change', filter);
node.addEventListener('change', () => {
	filter();
	history.replaceState(
		null,
		'',
		node.value ? `#${node.value}` : location.pathname,
	);
});
form.querySelector('button').addEventListener('click', () => {
	form.reset();
	history.replaceState(null, '', location.pathname);
	filter();
});
window.addEventListener('hashchange', selectNode);
selectNode();
