import { Text } from './Text.ts';

export class SplittableText extends Text {
	get splittable(): boolean {
		return true;
	}

	/**
	 * @description Split the text node into multiple text nodes that fit on the page
	 * @param {Number} startingY the starting y position of the text node
	 * @returns {Array<Column>} an array of text nodes that are split
	 */
	split(startingY: number, extraMargin = 0, atPageStart = false): Text[] {
		let currentY =
			startingY +
			(atPageStart ? 0 : this.flowMarginTop) +
			this.renderer.toPDFUnit(this.totalPaddingY);

		if (
			this.calculateTextHeight(this.lines) <=
			this.renderer.doc.internal.pageSize.height - currentY
		) {
			return [this];
		}

		const splits = [];
		let currentSplit = [];
		for (let i = 0; i < this.lines.length; i++) {
			const line = this.lines[i];
			if (
				currentY + this.calculateTextHeight([...currentSplit, line]) >
				this.renderer.doc.internal.pageSize.height
			) {
				if (i > 0) {
					splits.push(
						new Text(this.renderer, currentSplit.join('\n'), {
							...this.settings,
							marginTop: splits.length ? 0 : this.settings.marginTop,
							marginBottom: 0,
						}).setParent(this),
					);
					currentSplit = [];
				}
				currentY =
					this.renderer.totalPageMargins +
					this.renderer.toPDFUnit(this.totalPaddingY) +
					extraMargin;
			}
			currentSplit.push(line);
		}
		if (currentSplit.length > 0) {
			splits.push(
				new Text(this.renderer, currentSplit.join('\n'), {
					...this.settings,
					marginTop: splits.length ? 0 : this.settings.marginTop,
				}).setParent(this),
			);
		}
		return splits;
	}
}
