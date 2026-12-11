import { Transformer } from '@parcel/plugin';
import { apiReference } from './api-reference.mjs';

export default new Transformer({
	transform({ asset }) {
		const source = asset.getCode();
		const marker = '<!-- api-reference -->';
		if (source.includes(marker)) {
			asset.setCode(source.replace(marker, apiReference));
		}
	},
});
