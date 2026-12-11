for (const [group, install] of document
	.querySelectorAll('.install-tabs')
	.entries()) {
	const panels = [...install.querySelectorAll(':scope > pre')];
	const tablist = document.createElement('div');
	tablist.setAttribute('role', 'tablist');
	tablist.setAttribute('aria-label', 'Package manager');

	const tabs = panels.map((panel, index) => {
		const tab = document.createElement('button');
		tab.type = 'button';
		tab.id = `install-${group}-tab-${index}`;
		tab.textContent = panel.textContent.trim().split(/\s+/, 1)[0];
		tab.setAttribute('role', 'tab');
		panel.id = `install-${group}-panel-${index}`;
		tab.setAttribute('aria-controls', panel.id);
		panel.setAttribute('role', 'tabpanel');
		panel.setAttribute('aria-labelledby', tab.id);
		panel.tabIndex = 0;
		tablist.append(tab);
		return tab;
	});

	function select(index) {
		for (const [i, tab] of tabs.entries()) {
			const selected = i === index;
			tab.setAttribute('aria-selected', String(selected));
			tab.tabIndex = selected ? 0 : -1;
			panels[i].hidden = !selected;
		}
	}

	for (const [i, tab] of tabs.entries()) {
		tab.addEventListener('click', () => select(i));
		tab.addEventListener('keydown', (event) => {
			const next = {
				ArrowLeft: (i + tabs.length - 1) % tabs.length,
				ArrowRight: (i + 1) % tabs.length,
				Home: 0,
				End: tabs.length - 1,
			}[event.key];
			if (next === undefined) return;
			event.preventDefault();
			select(next);
			tabs[next].focus();
		});
	}
	select(0);
	install.prepend(tablist);
}
