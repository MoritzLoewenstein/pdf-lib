type Dimensions = { width: number; height: number };

export async function fitImageSize(
	width: number | 'auto',
	height: number | 'auto',
	maxWidth: number,
	maxHeight: number,
	dimensions: () => Promise<Dimensions>,
	insets = { width: 0, height: 0 },
): Promise<Dimensions> {
	maxWidth -= insets.width;
	maxHeight -= insets.height;
	if (typeof width === 'number') width -= insets.width;
	if (typeof height === 'number') height -= insets.height;
	if (maxWidth <= 0 || maxHeight <= 0)
		throw new Error(
			'Image maxWidth and maxHeight must leave room inside its padding and borders.',
		);
	if (
		(insets.width && width !== 'auto' && width <= 0) ||
		(insets.height && height !== 'auto' && height <= 0)
	)
		throw new Error(
			'Image width and height must leave room inside its padding and borders.',
		);
	if (width === 'auto' || height === 'auto') {
		const natural = await dimensions();
		if (natural.width <= 0 || natural.height <= 0)
			throw new Error('Image dimensions must be greater than zero.');
		const ratio = natural.width / natural.height;
		if (width === 'auto')
			width = height === 'auto' ? natural.width : height * ratio;
		if (height === 'auto') height = width / ratio;
	}
	const scale = Math.min(1, maxWidth / width, maxHeight / height);
	return {
		width: width * scale + insets.width,
		height: height * scale + insets.height,
	};
}
