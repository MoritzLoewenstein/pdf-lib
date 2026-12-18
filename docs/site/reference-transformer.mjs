import { Transformer } from '@parcel/plugin';
import { apiReference } from './api-reference.mjs';

export default new Transformer({
	transform({ asset }) {
		const source = asset.getCode();
		const marker = /<!-- (api-reference|web-support) -->/;
		if (marker.test(source))
			asset.setCode(source.replace(marker, (_, page) => apiReference(page)));
	},
});
