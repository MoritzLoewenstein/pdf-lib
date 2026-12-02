type Dimensions = { width: number; height: number };

export async function fitImageSize(
	width: number | 'auto',
	height: number | 'auto',
	maxWidth: number,
	maxHeight: number,
	dimensions: () => Promise<Dimensions>,
): Promise<Dimensions> {
	if (maxWidth <= 0 || maxHeight <= 0)
		throw new Error('Image maxWidth and maxHeight must be greater than zero.');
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
	return { width: width * scale, height: height * scale };
}
