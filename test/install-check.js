/**
 * 临时自测：验证 installApp 的「临时目录下载 → 校验 → 安装 / 重试补缺」行为。
 * 复制 dist 到 /tmp 并改写常量，用真实 bash 执行（需要网络访问 raw.githubusercontent.com）。
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const root = "/tmp/mclp-install-test";
fs.rmSync(root, { recursive: true, force: true });
fs.mkdirSync(root, { recursive: true });
fs.cpSync(path.join(__dirname, "..", "dist"), path.join(root, "dist"), { recursive: true });

const constantsPath = path.join(root, "dist", "shared", "constants.js");
let constants = fs.readFileSync(constantsPath, "utf8");
constants = constants.replace(/\/root\/operit_mcloud_proxy/g, path.join(root, "runtime"));
constants = constants.replace(/https:\/\/raw\.githubusercontent\.com\/lzp665\/mc-loud-proxy\/main/g, "https://raw.githubusercontent.com/lzp665/mc-loud-proxy/main");
fs.writeFileSync(constantsPath, constants);

globalThis.Tools = {
    System: {
        terminal: {
            create: async () => ({ sessionId: "test" }),
            exec: async (_id, command) => {
                try {
                    const out = execFileSync("bash", ["-c", command], { encoding: "utf8", timeout: 200000 });
                    return { output: out, exitCode: 0 };
                } catch (e) {
                    return { output: String(e.stdout || "") + String(e.stderr || ""), exitCode: 1 };
                }
            },
        },
    },
};

const runtime = require(path.join(root, "dist", "shared", "runtime.js"));
const APP_DIR = path.join(root, "runtime", "app");

(async () => {
    // 1) 预置一个「上次下载中断」的半截 server.mjs（无校验记录）
    fs.mkdirSync(APP_DIR, { recursive: true });
    fs.writeFileSync(path.join(APP_DIR, "server.mjs"), "// half downloaded");
    const first = await runtime.installApp();
    if (!first.success) throw new Error("first install failed: " + JSON.stringify(first));
    for (const f of ["server.mjs", "setup.html", "package.json"]) {
        const size = fs.statSync(path.join(APP_DIR, f)).size;
        if (size < 100) throw new Error(`${f} looks incomplete: ${size}`);
    }
    if (fs.readFileSync(path.join(APP_DIR, "server.mjs"), "utf8").includes("half downloaded"))
        throw new Error("half downloaded file was not replaced");
    console.log("retry-after-interrupted ok:", first.message);

    // 2) 第二次应命中缓存（不重新下载）
    const t0 = Date.now();
    const second = await runtime.installApp();
    if (!second.success) throw new Error("second install failed: " + JSON.stringify(second));
    console.log("cached ok:", second.message, `${Date.now() - t0}ms`);

    // 3) 删掉一个文件 -> 只补缺的那个
    fs.rmSync(path.join(APP_DIR, "setup.html"));
    const third = await runtime.installApp();
    if (!third.success) throw new Error("third install failed: " + JSON.stringify(third));
    if (fs.statSync(path.join(APP_DIR, "setup.html")).size < 100) throw new Error("setup.html not restored");
    console.log("fill-missing ok:", third.message);

    // 4) 把常量指向坏地址模拟下载失败：不应留下「已就绪」标记
    constants = constants.replace(/https:\/\/raw\.githubusercontent\.com\/lzp665\/mc-loud-proxy\/main/g, "https://raw.githubusercontent.com/lzp665/mc-loud-proxy/no-such-branch");
    fs.writeFileSync(constantsPath, constants);
    delete require.cache[require.resolve(constantsPath)];
    delete require.cache[require.resolve(path.join(root, "dist", "shared", "runtime.js"))];
    fs.rmSync(path.join(APP_DIR, "package.json"));
    const broken = require(path.join(root, "dist", "shared", "runtime.js"));
    const fourth = await broken.installApp();
    if (fourth.success) throw new Error("broken URL should fail: " + JSON.stringify(fourth));
    if (fs.existsSync(path.join(APP_DIR, ".mclp-ok-package.json"))) throw new Error("stale ok marker left");
    if (fs.existsSync(path.join(APP_DIR, "package.json"))) throw new Error("partial package.json should not be installed");
    console.log("download-failure ok:", fourth.message);
    console.log("INSTALL CHECK ALL OK");
})().catch((e) => { console.error("FAIL:", e); process.exit(1); });
