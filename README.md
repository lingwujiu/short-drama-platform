# 短剧创作平台

一个用于管理短剧剧本、分场、生成视频的 Web 平台。支持 Seedance 2.0 和 Happy Horse 欢乐马两个视频生成引擎。

## 架构

```
浏览器 ──→ 短剧平台(:3312)
              ├─ /api/scripts/*        → 剧本/场景管理
              ├─ /api/tasks/*          → Seedance 2.0 视频生成
              ├─ /api/happy-house/*    → Happy Horse 视频生成
              ├─ /api/uploads/*        → 媒体上传
              └─ /api/export/*         → 视频导出
```

Seedance 工作台功能已集成到本项目中，无需单独启动工作台服务。

## 快速开始

### 前置条件

- Node.js >= 18
- 火山方舟 API Key

### 启动

```bash
cd /Users/lingwujiu/short-drama-platform
node server.mjs
```

访问 http://localhost:3312

### 配置

创建 `.env` 文件：

```bash
PORT=3312
ARK_API_KEY=你的火山方舟APIKey
ARK_BASE_URL=https://ark.cn-beijing.volces.com
ARK_MODEL=doubao-1-5-thinking-pro-250415
```

## 项目结构

```
short-drama-platform/
├── server.mjs                  # Node.js 主服务器
├── workbench-api.mjs           # 集成的 Seedance/Happy Horse 工作台 API
├── package.json
├── .env.example
├── README.md
├── data/
│   ├── scripts/                # 剧本 JSON 文件
│   ├── characters/             # 角色 JSON 文件
│   └── exports/                # 导出视频
└── public/
    ├── index.html + app.js     # 剧本列表首页
    ├── script.html + script.js # 剧本详情（集数+场景管理）
    ├── scene.html + scene.js   # 场景编辑器
    ├── characters.html         # 角色管理
    ├── dashboard.html          # 进度看板
    └── style.css               # 共享样式
```

## 功能说明

### 剧本管理

- 创建/编辑/删除剧本
- 设置剧本名称、类型（都市/古装/悬疑/喜剧等）、简介
- 每个剧本可添加多个集数

### 集数管理

- 在剧本下添加/编辑/删除集数
- 自动编号

### 场景管理

- 每个集数下添加多个场景
- 每个场景可独立配置：
  - **引擎**：Seedance 2.0 或 Happy Horse 欢乐马
  - **模式**：t2v（文生视频）、i2v（图生视频）等
  - **参数**：分辨率、比例、时长
  - **提示词**：详细的视频生成描述
  - **参考图片**：支持多张参考图 URL
  - **出场角色**：关联角色库中的角色

### 视频生成

- 单场景生成：点击场景的"生成"按钮
- 批量生成：一键为整集所有草稿/失败场景提交生成任务
- 状态轮询：自动刷新生成状态（草稿 → 生成中 → 已完成/失败）
- 重试：失败场景可一键重试

### 角色管理

- 创建/编辑/删除角色
- 角色包含：名称、描述、参考图片
- 图片支持实时预览、灯箱查看（点击放大、左右切换、键盘导航）
- 角色可在场景中关联，场景表格显示角色名称

### 进度看板

- 全局统计：剧本数、总场景、各状态数量
- 各剧本进度条：显示完成百分比
- 自动刷新

## API 端点

### 剧本

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/scripts` | 剧本列表 |
| POST | `/api/scripts` | 创建剧本 |
| GET | `/api/scripts/:id` | 剧本详情 |
| PUT | `/api/scripts/:id` | 更新剧本 |
| DELETE | `/api/scripts/:id` | 删除剧本 |

### 集数

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/scripts/:id/episodes` | 添加集数 |
| PUT | `/api/scripts/:id/episodes/:epId` | 更新集数 |
| DELETE | `/api/scripts/:id/episodes/:epId` | 删除集数 |

### 场景

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/scripts/:id/episodes/:epId/scenes` | 添加场景 |
| PUT | `/api/scripts/:id/episodes/:epId/scenes/:scnId` | 更新场景 |
| DELETE | `/api/scripts/:id/episodes/:epId/scenes/:scnId` | 删除场景 |
| POST | `.../scenes/:scnId/generate` | 触发生成 |
| GET | `.../scenes/:scnId/status` | 查询状态 |
| POST | `.../scenes/:scnId/retry` | 重试失败场景 |
| POST | `/api/scripts/:id/episodes/:epId/batch-generate` | 批量生成 |

### 角色

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/characters` | 角色列表 |
| POST | `/api/characters` | 创建角色 |
| GET | `/api/characters/:id` | 角色详情 |
| PUT | `/api/characters/:id` | 更新角色 |
| DELETE | `/api/characters/:id` | 删除角色 |

### 其他

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/dashboard` | 全局进度统计 |
| GET | `/api/dashboard/:scriptId` | 单剧本进度 |
| GET | `/api/config` | 服务配置和引擎连接状态 |
| POST | `/api/export/episode/:sid/:epid` | 导出整集视频 |

## 数据模型

### 剧本 (data/scripts/{id}.json)

```json
{
  "id": "scr_xxx",
  "title": "我的短剧",
  "synopsis": "简介...",
  "genre": "都市",
  "created_at": "2026-05-23T...",
  "updated_at": "2026-05-23T...",
  "characters": ["char_xxx"],
  "episodes": [...]
}
```

### 场景字段

| 字段 | 说明 | 可选值 |
|------|------|--------|
| engine | 生成引擎 | `seedance`, `happyhorse` |
| mode | 生成模式 | Seedance: `t2v`, `i2v_first`, `i2v_first_last`, `reference_image`, `multimodal`, `edit_video`, `extend_video`; Happy Horse: `t2v`, `i2v`, `r2v`, `video_edit` |
| status | 状态 | `draft`, `generating`, `completed`, `failed` |
| resolution | 分辨率 | `480p`, `720p`, `1080p` |
| ratio | 比例 | `9:16`, `16:9`, `1:1` |
| duration | 时长(秒) | `3`, `5`, `8`, `10` |

### 角色 (data/characters/{id}.json)

```json
{
  "id": "char_xxx",
  "name": "小美",
  "description": "25岁女性，长发",
  "reference_images": [{ "id": "img_xxx", "url": "https://..." }],
  "created_at": "...",
  "updated_at": "..."
}
```

## 引擎对比

| | Seedance 2.0 | Happy Horse |
|---|---|---|
| API 路径 | `/api/tasks` | `/api/happy-house/tasks` |
| 模型 | `doubao-seedance-2-0-*` | `happyhorse-1.0-*` |
| 模式 | t2v / i2v_first / i2v_first_last / reference_image / reference_video / multimodal / edit_video / extend_video | t2v / i2v / r2v / video_edit |
| 创建任务 payload | `{ content, model, resolution, ratio, duration }` | `{ mode, model, input: { prompt, media }, parameters }` |

## 使用流程

1. 启动短剧平台 `node server.mjs`
2. 创建角色 → 上传参考图片
3. 创建剧本 → 添加集数 → 添加场景
4. 每个场景选择引擎、模式，填写提示词，关联角色
5. 点击生成 → 前端自动轮询状态 → 完成后显示视频
6. 看板页面总览所有剧本进度
