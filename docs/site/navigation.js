const page = location.pathname.replace(/\/$/, '/index.html');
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

const modes = document.querySelectorAll('.color-modes button');
const systemDark = matchMedia('(prefers-color-scheme: dark)');
const key = 'pdf-lib-color-mode';
let mode = 'system';
try {
	const saved = localStorage.getItem(key);
	if (saved === 'dark' || saved === 'light') mode = saved;
} catch {
	// The control still works when browser storage is unavailable.
}

function applyMode() {
	document.documentElement.dataset.theme =
		mode === 'system' ? (systemDark.matches ? 'dark' : 'light') : mode;
	for (const button of modes) {
		button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
	}
}

for (const button of modes) {
	button.addEventListener('click', () => {
		mode = button.dataset.mode;
		applyMode();
		try {
			localStorage.setItem(key, mode);
		} catch {
			// The selection applies for this page even if it cannot be saved.
		}
	});
}
systemDark.addEventListener('change', applyMode);

// Leave one paint on the dark stylesheet defaults before resolving System.
requestAnimationFrame(() => requestAnimationFrame(applyMode));

if (document.querySelector('.install-tabs')) {
	import('./install-tabs.js');
}
