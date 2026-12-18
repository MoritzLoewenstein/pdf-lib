const page =
	document.querySelector('#all-examples:not([hidden])')?.pathname ??
	location.pathname.replace(/\/$/, '/index.html');
for (const link of document.querySelectorAll('.sidebar nav a')) {
	if (link.pathname === page) link.setAttribute('aria-current', 'page');
}

const mobile = matchMedia('(max-width: 43rem)');
const menuToggle = document.querySelector('.menu-toggle');
const menu = document.querySelector('#sidebar-menu');
const sourceLink = document.querySelector('.source-link');
const sidebarFooter = document.querySelector('.sidebar-footer');

function setMenuOpen(open) {
	menuToggle.setAttribute('aria-expanded', String(open));
	menu.hidden = mobile.matches && !open;
}

function syncNavigation() {
	menuToggle.hidden = !mobile.matches;
	if (mobile.matches) menuToggle.before(sourceLink);
	else sidebarFooter.append(sourceLink);
	setMenuOpen(false);
}

menuToggle.addEventListener('click', () => setMenuOpen(menu.hidden));
document.querySelector('.sidebar').addEventListener('keydown', (event) => {
	if (event.key === 'Escape' && mobile.matches && !menu.hidden) {
		setMenuOpen(false);
		menuToggle.focus();
	}
});
mobile.addEventListener('change', syncNavigation);
syncNavigation();

if (document.querySelector('.install-tabs')) {
	import('./install-tabs.js');
}
if (document.querySelector('.compat')) {
	import('./web-filter.js');
}

for (const code of document.querySelectorAll('.article pre > code')) {
	const button = document.createElement('button');
	button.type = 'button';
	button.className = 'copy-code';
	button.setAttribute('aria-live', 'polite');
	button.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
		<rect x="8" y="8" width="14" height="14" rx="2"/>
		<path d="M5 16H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v1"/>
		<path/>
	</svg>`;
	const mark = button.querySelector('path:last-child');
	function show(label, path = '') {
		button.title = label;
		button.setAttribute('aria-label', label);
		mark.setAttribute('d', path);
	}
	show('Copy code');
	let reset;
	button.addEventListener('click', async () => {
		clearTimeout(reset);
		try {
			await navigator.clipboard.writeText(code.textContent.trimEnd());
			show('Copied', 'M11 15l3 3 5-6');
		} catch {
			show('Copy failed', 'M12 12l6 6m0-6-6 6');
		}
		reset = setTimeout(() => show('Copy code'), 2000);
	});
	code.after(button);
}
