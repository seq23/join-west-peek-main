// The site words + photos editor (functions/_lib/site-words/editor.mjs). Same path on both sites.
import { handleEditor } from '../_lib/site-words/editor.mjs';

export const onRequest = (context) => handleEditor(context);
