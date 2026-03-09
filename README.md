# ShadowJP 日本語跟読学習プラットフォーム

YouTube + B站双平台日语学习网站，支持跟读练习、逐句暂停、录音对比、生词收藏和艾宾浩斯复习。

---

## 🚀 部署到 Vercel（免费，5分钟完成）

### 方法一：通过 GitHub 部署（推荐）

1. 注册 [GitHub](https://github.com) 账号（免费）
2. 新建一个仓库，上传本项目所有文件
3. 注册 [Vercel](https://vercel.com) 账号，用 GitHub 登录
4. 点击 **Add New Project** → 选择你的仓库 → 点击 **Deploy**
5. 等待约 2 分钟，Vercel 自动生成网址（如 `shadowjp.vercel.app`）
6. 把网址分享给朋友即可！

### 方法二：直接拖拽部署

1. 先在本地运行 `npm install && npm run build`，生成 `build/` 文件夹
2. 去 [vercel.com](https://vercel.com) 登录
3. 把 `build/` 文件夹直接拖进 Vercel 网页
4. 完成！

---

## 💻 本地运行（PyCharm / VSCode）

```bash
# 安装依赖（只需第一次）
npm install

# 启动开发服务器
npm start

# 浏览器打开 http://localhost:3000
```

---

## ⚙️ 使用说明

### B站视频（无需VPN，中国大陆直接使用）
1. 打开 bilibili.com 找到想学的日语视频
2. 复制视频链接，粘贴到 ShadowJP 的 B站导入框
3. 填写视频标题，点击导入
4. AI 自动分析难度、生成翻译字幕

### YouTube 视频（需要 VPN）
1. 在 ⚙️ 设置中填入 YouTube Data API v3 密钥
2. 直接在站内搜索关键词导入视频

### 获取 YouTube API Key
1. 打开 [console.cloud.google.com](https://console.cloud.google.com)
2. 创建项目 → 启用 **YouTube Data API v3**
3. 凭据 → 创建 API 密钥 → 复制到设置页面

---

## 📚 功能介绍

| 功能 | 说明 |
|------|------|
| 🎬 自由看 | 正常观看，点词收藏生词 |
| 🔁 跟读练习 | 点字幕自动跳到那句循环播放 |
| ⏸️ 逐句练习 | 每句结束自动暂停等你跟读 |
| 🎙️ 录音对比 | 录下自己的声音与原声对比 |
| ⭐ 生词收藏 | 点击生词/句子一键收藏 |
| 📖 艾宾浩斯复习 | 按 1→2→4→7→15→30→60 天间隔自动提醒复习 |
| 👁️ 字幕遮挡 | 一键遮挡视频原字幕，强迫自己看翻译练习 |

---

## 🗂️ 项目结构

```
shadowjp/
├── public/
│   └── index.html
├── src/
│   ├── index.js
│   └── App.js          # 全部逻辑在这一个文件里
├── package.json
├── vercel.json
└── README.md
```

---

## 📝 数据存储说明

所有数据（API Key、导入的视频、收藏的生词）保存在**浏览器本地存储（localStorage）**中，不会上传到任何服务器，完全私密。清除浏览器缓存会丢失数据，建议定期导出生词（功能开发中）。
