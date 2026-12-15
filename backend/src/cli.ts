import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { openPool, assertMigrated, migrate } from './database.js';
import { createAdmin } from './identity.js';

async function password() {
  if (!process.stdin.isTTY) {
    let s = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) {
      s += chunk;
      if (s.length > 256) throw new Error('密码输入过长');
    }
    return s.replace(/\r?\n$/, '');
  }
  const prompt = createInterface({
    input: process.stdin, terminal: true,
    output: new Writable({write(_buf, _enc, done) { done(); }})
  });
  try {
    process.stdout.write('输入管理员密码（8 至 128 字符，不回显） ');
    const first = await prompt.question('');
    process.stdout.write('\n再次输入密码 ');
    if (first !== await prompt.question('')) throw new Error('两次输入的密码不一致');
    return first;
  } finally { prompt.close(); process.stdout.write('\n'); }
}

async function run() {
  const [command, username, name] = process.argv.slice(2);
  if (command !== 'migrate' && !(command === 'admin' && username)) {
    throw new Error('初始化请用 npm run migrate，创建首位管理员请用 npm run admin -- 登录名 显示名');
  }
  const pool = openPool();
  try {
    if (command === 'migrate') {
      const applied = await migrate(pool);
      console.log(applied.length ? '已完成迁移 '+applied.join(' / ') : '数据库已是最新版本');
    } else {
      await assertMigrated(pool);
      await createAdmin(pool, username, await password(), name || username);
      console.log('首位管理员创建成功');
    }
  } finally { await pool.end(); }
}
run().catch(e => { console.error(e.message); process.exitCode=1; });
