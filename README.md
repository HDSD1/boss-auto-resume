# Boss 直聘简历自动同步（Windows 免 Python 打包版）

面向**没有安装 Python、不想折腾环境**的 Windows 同学：保留完整的 **Word / WPS 保存 `.docx` 自动无损转 `.pdf` + Boss 直聘一键删旧并上传** 能力，双击 `BossResumeSync.exe` 即可使用。

## 最终用户使用步骤（无需安装 Python）

1. **下载并解压发布包** `BossResumeSync-Windows.zip`（内含 `BossResumeSync.exe` 和 `boss-resume-sync` 文件夹）。
2. **启动本地服务**：直接双击 **`BossResumeSync.exe`**，保持窗口在后台开着即可（首次启动若 Windows SmartScreen 提示，点「更多信息 → 仍要运行」）。
3. **加载浏览器插件**：
   - 打开 Chrome 地址栏输入 `chrome://extensions/`（Edge 输入 `edge://extensions/`）回车；
   - 打开右上角 **开发者模式**；
   - 点击 **加载已解压的扩展程序**，选中解压目录里的 **`boss-resume-sync`** 文件夹。
4. **选择简历文件**：
   - 点击浏览器右上角插件图标（`B`），点 **「浏览选择」**，在弹出的窗口里选中你的 `.docx` 简历；
   - 同文件夹下有多份简历（如开发、算法）时，可直接点击顶部标签一键切换。
5. **日常使用**：
   - 在 Word / WPS 里微改简历按 `Ctrl+S` 保存（后台自动静默更新 PDF）；
   - 打开 Boss 直聘个人简历页（`https://www.zhipin.com/web/geek/resume`），点击右下角 **「同步最新简历」** 即可自动删除同名旧附件、上传最新版并自动点击「确定添加」。

---

## 开发者如何打包分发包

### 方式一：本地一键打包（Windows）

```powershell
pip install -r requirements.txt pyinstaller
.\build_exe.ps1
```

打包完成后，可直接把 `dist\BossResumeSync-Windows.zip` 发给同学使用。

### 方式二：GitHub Actions 自动打包

本分支已内置 `.github/workflows/build-exe.yml`：
- 在 GitHub 仓库的 **Actions → Build Windows EXE Release** 手动点击 **Run workflow**，即可云端生成 `BossResumeSync-Windows.zip` 下载包；
- 或推送版本标签（如 `git tag v1.0.0 && git push origin v1.0.0`），自动创建 GitHub Release 并附带压缩包。
