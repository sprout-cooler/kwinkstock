import { injectBaseHref, resolveBaseFor, stripGatewayPrefix } from '../dist/lib/gateway-prefix.js';

let failed = 0;
const check = (name, actual, expected) => {
  const ok = actual === expected;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) console.log(`      期望: ${JSON.stringify(expected)}\n      实际: ${JSON.stringify(actual)}`);
};

const P = '/app/kwinkstock';

// resolveBaseFor
check('网关前缀请求 → base 带前缀', resolveBaseFor('/app/kwinkstock', P), '/app/kwinkstock/');
check('网关前缀+子路径 → base 带前缀', resolveBaseFor('/app/kwinkstock/assets/x.js', P), '/app/kwinkstock/');
check('根路径(直连TCP) → base 根', resolveBaseFor('/', P), '/');
check('资源路径(直连TCP) → base 根', resolveBaseFor('/assets/x.js', P), '/');
check('空前缀 → base 根', resolveBaseFor('/anything', ''), '/');

// stripGatewayPrefix
check('剥离前缀', stripGatewayPrefix('/app/kwinkstock/api/health', P), '/api/health');
check('剥离后仅前缀', stripGatewayPrefix('/app/kwinkstock', P), '/');
check('无前缀时原样', stripGatewayPrefix('/api/health', P), '/api/health');

// injectBaseHref
const html1 = '<html><head><title>x</title></head><body></body></html>';
const out1 = injectBaseHref(html1, '/app/kwinkstock/');
check('注入 base', out1.includes('<base href="/app/kwinkstock/" />'), true);
check('base 在 head 之后', out1.indexOf('<base') > out1.indexOf('<head>'), true);

const html2 = '<html><head><base href="/" /><title>x</title></head></html>';
const out2 = injectBaseHref(html2, '/app/kwinkstock/');
check('替换已有 base', (out2.match(/<base/g) || []).length, 1);
check('base 值已更新', out2.includes('<base href="/app/kwinkstock/" />'), true);

const out3 = injectBaseHref('<div>no html tag</div>', '/');
check('无 html/head 时仍能注入', out3.includes('<base href="/" />'), true);

// 端到端：模拟前端相对路径解析
const base = resolveBaseFor('/app/kwinkstock', P);
const browserResolve = (rel) => new URL(rel, `http://nas.local${base}`).pathname;
check('相对 api/health 解析正确', browserResolve('api/health'), '/app/kwinkstock/api/health');
check('相对 assets/x.js 解析正确', browserResolve('assets/x.js'), '/app/kwinkstock/assets/x.js');

console.log(`\n${failed === 0 ? '全部通过' : failed + ' 项失败'}`);
process.exit(failed === 0 ? 0 : 1);
