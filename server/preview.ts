import { CODE_ALPHABET, CODE_LENGTH } from '../shared/protocol.ts';

const CODE = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);

/** Tags that chat apps read to show a card for a shared link. All inputs come from the request. */
export function previewTags(proto: string, host: string | undefined, room: string | null): string {
  if (!host || !/^[\w.-]+(:\d+)?$/.test(host)) return '';
  const origin = `${proto === 'https' ? 'https' : 'http'}://${host}`;
  const code = room?.toUpperCase() ?? '';
  const title = CODE.test(code) ? `Join my ludo room ${code}` : 'Chhokka: ludo for two';
  const tags: [string, string][] = [
    ['og:type', 'website'],
    ['og:title', title],
    ['og:description', 'Tap to play. No sign-up needed.'],
    ['og:image', `${origin}/share.jpg`],
    ['og:image:width', '1200'],
    ['og:image:height', '630'],
  ];
  return `${tags.map(([p, c]) => `<meta property="${p}" content="${c}">`).join('')}<meta name="twitter:card" content="summary_large_image">`;
}
