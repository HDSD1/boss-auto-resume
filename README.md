# Boss 直聘简历自动同步

自动监听本地 Word/WPS 简历（`.docx`）保存事件并静默转为 PDF，通过 Chrome MV3 插件在 Boss 直聘个人简历页一键完成「先拉取校验 → 删除同名旧附件 → 上传新版 PDF」。

## 项目结构

```text
boss-explore/
├── config.json              # 本地路径与上传文件名配置
├── requirements.txt         # Python 依赖
├── server.py                # 本地监听、转换与 HTTP 服务
└── boss-resume-sync/        # Chrome MV3 插件目录
    ├── manifest.json
    ├── background.js        # Service Worker，负责请求本地服务避开混合内容拦截
    └── content.js           # 注入悬浮按钮，执行删旧与上传
```

## 相对初版方案的改进

1. **避免 HTTPS → HTTP 拦截**：由 `background.js`（MV3 Service Worker）拉取 `http://127.0.0.1:5000/latest-resume` 再传给 `content.js`，绕过现代 Chrome 的 Mixed Content / Private Network Access 限制。
2. **先拉取、再删旧**：只有成功拿到本地最新 PDF 后才会删除 Boss 直聘上的旧简历，避免本地服务未启动时误删已有简历。
3. **独立 COM 实例 + 原子替换**：使用 `win32com.client.DispatchEx` 启动独立 Word/WPS 进程（不会误关你正在编辑的文档），先写临时 PDF 再 `os.replace` 替换。
4. **兼容原子保存与防抖**：同时监听 `on_modified` / `on_created` / `on_moved`，过滤 `~$` 临时文件，并等待文件锁释放。
5. **单一配置源**：只需修改 `config.json`，插件自动读取服务端返回的 `X-Resume-Filename`，无需两处硬编码。
6. **SPA 路由适配**：监听 `/web/geek/*` 下的路由变化与页面渲染时机，确保悬浮按钮稳定出现。

## 安装与使用

### 1. 安装 Python 依赖（Windows）

```powershell
pip install -r requirements.txt
```

### 2. 修改配置

编辑 `config.json`，填入你本地简历的实际路径与希望上传的文件名：

```json
{
  "docx_path": "D:\\Resume\\我的简历.docx",
  "pdf_path": "D:\\Resume\\我的简历.pdf",
  "upload_filename": "我的简历.pdf",
  "host": "127.0.0.1",
  "port": 5000
}
```

### 3. 启动本地服务

```powershell
python server.py
```

启动后可访问 `http://127.0.0.1:5000/health` 检查状态；也可以 `POST http://127.0.0.1:5000/convert` 手动触发一次转换。

### 4. 加载 Chrome 插件

1. 打开 Chrome 访问 `chrome://extensions/`
2. 开启右上角 **开发者模式**
3. 点击 **加载已解压的扩展程序**，选择 `boss-resume-sync` 文件夹
4. 打开 Boss 直聘个人简历页（`https://www.zhipin.com/web/geek/resume`），点击右下角 **同步最新简历** 即可。

## 页面改版适配

如果 Boss 直聘前端改版导致提示未找到删除按钮、弹窗确认按钮或上传控件，按 `F12` 检查对应元素，修改 `boss-resume-sync/content.js` 顶部的 `SELECTORS` 常量后在 `chrome://extensions/` 点击刷新插件即可。
