const invite = new URLSearchParams(location.hash.slice(1)).get('invite');
if (invite && document.querySelector('#accept')) {
	document.querySelector('#login').hidden = true;
	document.querySelector('#accept').hidden = false;
	document.querySelector('#accept input[name=code]').value = invite;
	history.replaceState(null, '', '/');
}
const tabs = [...document.querySelectorAll('[role=tab]')];
for (const [index, tab] of tabs.entries()) {
	tab.addEventListener('click', () => {
		for (const button of tabs) {
			const selected = button === tab;
			button.setAttribute('aria-selected', String(selected));
			button.tabIndex = selected ? 0 : -1;
			document.getElementById(button.getAttribute('aria-controls')).hidden =
				!selected;
		}
		tab.focus();
	});
	tab.addEventListener('keydown', (event) => {
		const next = {
			ArrowLeft: index - 1,
			ArrowRight: (index + 1) % tabs.length,
			Home: 0,
			End: -1,
		}[event.key];
		if (next === undefined) return;
		event.preventDefault();
		tabs.at(next).click();
	});
}
const regenerate = document.getElementById('regenerate');
if (regenerate) {
	const result = document.getElementById('new-codes');
	const error = regenerate.querySelector('[role=alert]');
	const submit = regenerate.querySelector('button');
	const settings = document.getElementById('settings');
	const secret = document.getElementById('secret');
	let generation = 0;
	settings.addEventListener('close', () => {
		generation++;
		secret.textContent = '';
		result.hidden = true;
		result.querySelector('[data-copy]').textContent = 'copy';
		regenerate.hidden = false;
		regenerate.reset();
		error.hidden = true;
	});
	regenerate.addEventListener('submit', async (event) => {
		event.preventDefault();
		const current = generation;
		submit.disabled = true;
		error.hidden = true;
		try {
			const response = await fetch(regenerate.action, {
				method: 'POST',
				body: new URLSearchParams(new FormData(regenerate)),
			});
			if (!response.ok) {
				if (response.status === 403) throw new Error('invalid password');
				throw new Error();
			}
			const codes = await response.text();
			document.getElementById('remaining').textContent =
				`${codes.split('\n').length} recovery codes left.`;
			if (generation !== current) return;
			secret.textContent = codes;
			regenerate.reset();
			regenerate.hidden = true;
			result.hidden = false;
			result.querySelector('button').focus();
		} catch (e) {
			if (generation !== current) return;
			error.textContent =
				e.message === 'invalid password'
					? e.message
					: 'could not load recovery codes. try again.';
			error.hidden = false;
		} finally {
			submit.disabled = false;
		}
	});
}
document.getElementById('download-codes')?.addEventListener('click', () => {
	const codes = document.getElementById('secret').textContent;
	const link = document.createElement('a');
	link.download = 'pdf-lib-recovery-codes.txt';
	link.href = URL.createObjectURL(new Blob([codes], { type: 'text/plain' }));
	link.click();
	URL.revokeObjectURL(link.href);
});
const quotas = document.querySelector('.quotas');
if (quotas) {
	const perIp = quotas.querySelector('[name=quota]');
	const total = quotas.querySelector('[name=total_quota]');
	const error = document.getElementById('quota-error');
	function validate() {
		const invalid = total.valueAsNumber < perIp.valueAsNumber;
		error.hidden = !invalid;
		total.setCustomValidity(invalid ? error.textContent : '');
	}
	quotas.addEventListener('input', validate);
	validate();
}
if (document.querySelector('.created-key')) import('/highlight.js');
document.addEventListener('click', async (event) => {
	const { open, copy } = event.target.dataset;
	if (open) {
		const dialog = document.getElementById(open);
		if (open === 'example') {
			import('/highlight.js');
			dialog.querySelector('[data-copy]').textContent = 'copy typescript';
		}
		if (open === 'confirm') {
			const form = event.target.form;
			dialog.querySelector('h2').textContent = form.dataset.title;
			dialog.querySelector('p').textContent = form.dataset.confirm;
			const submit = dialog.querySelector('.solid');
			submit.textContent = event.target.textContent;
			submit.setAttribute('form', form.getAttribute('id'));
		}
		dialog.showModal();
		if (open === 'settings') tabs[0].click();
	}
	if (copy) {
		try {
			await navigator.clipboard.writeText(
				document.getElementById(copy).textContent,
			);
			event.target.textContent = 'copied';
		} catch {
			event.target.textContent = 'select and copy manually';
		}
	}
});
for (const upload of document.querySelectorAll('input[type=file]')) {
	let previous = '';
	upload.addEventListener('change', () => {
		const field = upload.form.elements.namedItem('name');
		const name = upload.files[0]?.name ?? '';
		upload.parentElement.lastElementChild.textContent =
			name || 'no file selected';
		if (!field.value || field.value === previous) field.value = name;
		previous = name;
	});
}
const dates = document.querySelectorAll('.plot text[data-date]');
if (dates.length && globalThis.Intl?.DateTimeFormat) {
	const formatter = new Intl.DateTimeFormat(navigator.language, {
		day: '2-digit',
		month: '2-digit',
		timeZone: 'UTC',
		calendar: 'gregory',
	});
	for (const label of dates) {
		label.textContent = formatter.format(new Date(label.dataset.date));
	}
}
for (const chart of document.querySelectorAll('.plot svg')) {
	const days = [...chart.querySelectorAll('.day')];
	const controls = document.createElement('div');
	controls.className = 'chart-controls';
	const detail = document.createElement('output');
	const previous = document.createElement('button');
	const next = document.createElement('button');
	previous.textContent = '←';
	next.textContent = '→';
	previous.setAttribute('aria-label', 'previous day');
	next.setAttribute('aria-label', 'next day');
	controls.append(previous, detail, next);
	chart.after(controls);
	let current;
	function select(index) {
		days[current]?.classList.remove('selected');
		current = index;
		const selected = days[index];
		selected.classList.add('selected');
		const label = selected.previousElementSibling;
		const date = document.createElement('time');
		date.dateTime = label.dataset.date;
		date.textContent = label.textContent;
		detail.replaceChildren(date);
		for (const value of selected.dataset.values.split(' · ')) {
			const item = document.createElement('span');
			item.textContent = value;
			detail.append(item);
		}
		previous.disabled = index === 0;
		next.disabled = index === days.length - 1;
	}
	previous.addEventListener('click', () => select(current - 1));
	next.addEventListener('click', () => select(current + 1));
	for (const [index, day] of days.entries()) {
		day.addEventListener('click', () => select(index));
		day.previousElementSibling.addEventListener('click', () => select(index));
	}
	select(days.length - 1);
}
