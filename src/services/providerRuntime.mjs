import { createHash, createDecipheriv } from 'node:crypto';
import vm from 'node:vm';

const pendingFetches = new Map();
let nextFetchId = 0;

process.on('message', (message) => {
  if (message?.type !== 'fetch-result' || !Number.isInteger(message.id)) return;
  const pending = pendingFetches.get(message.id);
  if (!pending) return;
  pendingFetches.delete(message.id);
  if (message.error) pending.reject(new Error(String(message.error)));
  else pending.resolve(message.response);
});

function fetchThroughParent(url, options = {}) {
  const id = ++nextFetchId;
  return new Promise((resolve, reject) => {
    pendingFetches.set(id, { resolve, reject });
    process.send({
      type: 'fetch',
      id,
      url: String(url),
      method: options.method || 'GET',
      headers: options.headers || {},
      body: options.body,
    });
  });
}

function textFromHtml(html) {
  if (!html) return '';
  return String(html)
    .replace(/<[^>]*>/g, '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, value) => String.fromCodePoint(parseInt(value, 16)))
    .replace(/&#(\d+);/g, (_, value) => String.fromCodePoint(parseInt(value, 10)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function loadHtml(html) {
  const source = String(html);
  return {
    find(selector) {
      let regex;
      if (selector.startsWith('.')) {
        const className = selector.slice(1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        regex = new RegExp(
          `<\\w+[^>]*class=["'][^"']*${className}[^"']*["'][^>]*>([\\s\\S]*?)<\\/\\w+>`,
          'gi',
        );
      } else if (selector.startsWith('#')) {
        const id = selector.slice(1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        regex = new RegExp(`<\\w+[^>]*id=["']${id}["'][^>]*>([\\s\\S]*?)<\\/\\w+>`, 'gi');
      } else {
        const tag = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        regex = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'gi');
      }
      const results = [];
      let match;
      while ((match = regex.exec(source)) !== null) {
        const fullTag = match[0];
        const content = match[1];
        results.push({
          text: () => textFromHtml(content),
          html: () => content,
          attr: (name) => {
            const safeName = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const attribute = fullTag.match(new RegExp(`${safeName}=["']([^"']*)["']`, 'i'));
            return attribute ? attribute[1] : null;
          },
        });
      }
      results.first = () => results[0] || { text: () => '', html: () => '', attr: () => null };
      results.attr = (name) => results.first().attr(name);
      results.text = () => results.first().text();
      return results;
    },
  };
}

function unpackJs(sourceText) {
  const source = String(sourceText);
  const open = source.indexOf("}('");
  const close = source.indexOf(".split('|'),0,{}))");
  if (open === -1 || close <= open) return source;
  const body = source.slice(open + 3, close);
  let end = 0;
  while (end < body.length && body.charAt(end) !== "'") {
    end += body.charAt(end) === '\\' ? 2 : 1;
  }
  if (body.charAt(end + 1) !== ',') return source;
  const payload = body.slice(0, end).replace(/\\'/g, "'");
  const tail = body.slice(end + 2);
  let radix = parseInt(tail, 10);
  if (!(radix >= 2 && radix <= 62)) radix = 62;
  const dictStart = tail.indexOf("'");
  const dictEnd = tail.lastIndexOf("'");
  if (dictStart === -1 || dictEnd <= dictStart) return source;
  const dict = tail.slice(dictStart + 1, dictEnd).split('|');
  const unbase = (token) => {
    let value = 0;
    for (const character of token) {
      const digit =
        character <= '9'
          ? character.charCodeAt(0) - 48
          : character >= 'a'
            ? character.charCodeAt(0) - 87
            : character.charCodeAt(0) - 29;
      if (digit >= radix) return -1;
      value = value * radix + digit;
    }
    return value;
  };
  return payload.replace(/[0-9A-Za-z]+/g, (token) => {
    const index = unbase(token);
    return index >= 0 && index < dict.length && dict[index] !== '' ? dict[index] : token;
  });
}

function decryptAes(algorithm, keyHex, ivHex, dataB64) {
  const key = Buffer.from(String(keyHex), 'hex');
  const iv = Buffer.from(String(ivHex), 'hex');
  if (key.length !== 32 || iv.length !== (algorithm === 'aes-256-ctr' ? 16 : 16)) {
    throw new Error('Invalid AES key or IV length');
  }
  const decipher = createDecipheriv(algorithm, key, iv);
  if (algorithm === 'aes-256-cbc') decipher.setAutoPadding(true);
  return Buffer.concat([decipher.update(Buffer.from(String(dataB64), 'base64')), decipher.final()]).toString(
    'utf8',
  );
}

function makeHost(providerId) {
  const host = Object.create(null);
  host.__SOURCE_ID = providerId;
  host.__providers = Object.create(null);
  host.__extractors = Object.create(null);
  host.URL = URL;
  host.URLSearchParams = URLSearchParams;
  host.atob = (value) => Buffer.from(String(value), 'base64').toString('binary');
  host.btoa = (value) => Buffer.from(String(value), 'binary').toString('base64');
  host.__fetch = async (_sourceId, url, options = {}) => {
    const response = await fetchThroughParent(url, options || {});
    return {
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      headers: response.headers || {},
      url: response.url || String(url),
      body: response.body || '',
      text: async () => response.body || '',
      json: async () => JSON.parse(response.body || ''),
    };
  };
  host.__console = () => {};
  host.__extractVideo = async (_sourceId, inputUrl, type, options = {}) => {
    const targetUrl = String(inputUrl);
    if (
      type === 'rabbit' ||
      type === 'megacloud' ||
      targetUrl.includes('megacloud.tv') ||
      targetUrl.includes('dokicloud.one') ||
      targetUrl.includes('rabbitstream.net')
    ) {
      const response = await host.__fetch(providerId, targetUrl, { headers: options.headers });
      const match = response.body.match(/sources:\s*(\[.*?\])/);
      if (match) return JSON.parse(match[1]);
      const idMatch = targetUrl.match(/embed-\d+\/([^?#]+)/);
      if (idMatch) {
        const id = idMatch[1];
        const apiUrl = targetUrl.includes('megacloud')
          ? `https://megacloud.tv/embed-2/ajax/e-1/getSources?id=${id}`
          : `https://rabbitstream.net/ajax/v2/embed-4/getSources?id=${id}`;
        const apiResponse = await host.__fetch(providerId, apiUrl, {
          headers: { 'X-Requested-With': 'XMLHttpRequest', Referer: targetUrl },
        });
        return JSON.parse(apiResponse.body);
      }
    }
    if (type === 'dood' || targetUrl.includes('dood')) {
      const response = await host.__fetch(providerId, targetUrl);
      const token = response.body.match(/\?token=([^&"']+)/);
      const pass = response.body.match(/\/pass_md5\/([^"']+)/);
      if (token && pass) {
        const passResponse = await host.__fetch(
          providerId,
          `https://d0000d.com/pass_md5/${pass[1]}`,
          { headers: { Referer: targetUrl } },
        );
        const url = `${passResponse.body}${Math.random().toString(36).slice(2)}?token=${token[1]}&expiry=${Date.now()}`;
        return [{ url, quality: 'Auto', container: 'mp4' }];
      }
    }
    throw new Error(`Extraction for type "${type || 'unknown'}" is not supported.`);
  };
  host.htmlText = textFromHtml;
  host.loadHtml = loadHtml;
  host.absUrl = (href, base) => {
    if (!href) return '';
    if (/^https?:\/\//i.test(href)) return href;
    if (href.startsWith('//')) return `https:${href}`;
    if (!base) return href;
    try {
      return new URL(href, base).toString();
    } catch {
      return href;
    }
  };
  host.unpackJs = unpackJs;
  host.sha256Hex = async (message) => createHash('sha256').update(String(message)).digest('hex');
  host.aesCtrDecrypt = async (options) =>
    decryptAes('aes-256-ctr', options?.keyHex, options?.counterHex, options?.dataB64);
  host.aesCbcDecrypt = async (options) =>
    decryptAes('aes-256-cbc', options?.keyHex, options?.ivHex, options?.dataB64);
  host.md5Hex = (message) => createHash('md5').update(String(message)).digest('hex');
  host.base64ToBytes = (value) => Array.from(Buffer.from(String(value), 'base64'));
  host.bytesToHex = (bytes) => Buffer.from(bytes).toString('hex');
  host.bytesToB64 = (bytes) => Buffer.from(bytes).toString('base64');
  return host;
}

export async function runProviderMethod({ providerId, code, method, args = [] }) {
  const host = makeHost(providerId);
  const wrapped = `(function() {
    var fetch = function(u, o) { return __fetch(__SOURCE_ID, u, o); };
    var extractVideo = function(u, t, o) { return __extractVideo(__SOURCE_ID, u, t, o); };
    var console = {
      log: function() { __console(__SOURCE_ID, 'log', Array.from(arguments)); },
      warn: function() { __console(__SOURCE_ID, 'warn', Array.from(arguments)); },
      error: function() { __console(__SOURCE_ID, 'error', Array.from(arguments)); }
    };
    ${code}
    __providers[__SOURCE_ID] = {
      getInfo: typeof getInfo === 'function' ? getInfo : null,
      getHome: typeof getHome === 'function' ? getHome : null,
      search: typeof search === 'function' ? search : null,
      popular: typeof popular === 'function' ? popular : null,
      getDetail: typeof getDetail === 'function' ? getDetail : null,
      getEpisodes: typeof getEpisodes === 'function' ? getEpisodes : null,
      getVideoSources: typeof getVideoSources === 'function' ? getVideoSources : null,
      getSettings: typeof getSettings === 'function' ? getSettings : null,
    };
  })();`;
  const context = vm.createContext(host, {
    name: `provider:${providerId}`,
    codeGeneration: { strings: false, wasm: false },
  });
  new vm.Script(wrapped, { filename: `provider-${providerId}.js` }).runInContext(context, {
    timeout: 2_000,
  });
  const provider = host.__providers[providerId];
  const target = provider?.[method];
  if (typeof target !== 'function') throw new Error(`Method "${method}" is not implemented.`);
  return await target.apply(provider, args);
}
