# DotA OMG Online — 跨电脑接力说明 (HANDOFF)

更新时间：2026-12-21

## 线上地址与链接
- **公网游戏**：https://dota-omg-online.onrender.com
- **GitHub 仓库**：https://github.com/zhpefeho-spec/dota-omg-online
- **Render 控制台**：https://dashboard.render.com/web/srv-dckjcd7lot8c73difgug
- **X 发布贴**：https://x.com/zhpefeho/status/2135025985150177568

## 另一台电脑如何继续开发
```bash
git clone https://github.com/zhpefeho-spec/dota-omg-online.git
cd dota-omg-online
node server.js
# 打开 http://localhost:3000
```
> 零外部 npm 依赖，只需要 Node.js >= 18。每次 `git push origin master`，Render 会自动重新部署上线。

## 目录结构
- `server.js`：原生 Node.js HTTP + RFC 6455 WebSocket 联机服务端（30Hz 模拟、自动分房、好友私房、90ms 防连点保护、全服击杀/存活双榜单、昵称唯一校验、固定速度 `BASE_SPD = 265 / MAX_SPD = 450`）
- `public/index.html`：联机版前端（可爱 3/4 视角 War3 英雄造形、平滑位置插值、1.0x 原生清晰像素、26 个 OMG 技能、开黑房号与一键复制邀请链接）
- `public/heroes/*.png`：已抠图透明底的 8 个精绘英雄备选贴图（`mk`, `bm`, `dh`, `invoker`, `pudge`, `es`, `lion`, `void`）
- `render.yaml` / `package.json`：Render 一键部署配置
- `prototypes/dota_omg_wtf.html`：2D 单机离线完整版原型
- `prototypes/dota_omg_3d.html`：Three.js 3D 实验版原型

## 已完成功能
- 8 个可爱 3/4 视角 War3 英雄模型（支持局内随时切换）
- 26 个经典 OMG 技能（18 普通 + 8 终极），0 CD / 0 耗蓝
- 地上抢装备（含必掉落的圣剑、大炮、蝴蝶、龙心、辉耀等）+ 三种神符
- 必填且全局唯一的玩家昵称
- 实时全服 **击杀榜** 与 **存活榜**（服务端持久化到 `leaderboard.json`）
- **联机速度锁定 `1.3x`（不可调）**
- **自动分房 + 好友私房开黑**：每房最多 10 位真人，支持 `?room=XXXX` 邀请链接直进同房；不足 6 人由 AI 补位
- **性能与防刷**：30Hz 同步 + `TCP_NODELAY` + 25s 心跳保活 + 客户端插值 + 90ms 施法防连点器 + 飞弹/区域上限

## 下一步建议待办
1. 为网页版增加**手机端横屏适配（左下角虚拟摇杆 + 右下角 QWER 技能键 + 换装按钮）**
2. 如需上架**微信小游戏**：改为原创非侵权名称（避开 DotA / War3）、准备国内已备案 `wss://` 域名与内容安全校验，将前端适配为 `game.js` + `game.json`
3. 若并发升高：Render 节点可切到 Singapore（新加坡）降低国内延迟，或升级至 Starter 实例
