# 找回消失的提交

采风队刚把松亭避雨点和电台清单分别提交，主分支就退回到北坡观景台那一版。打开实验台的“切换练习”，选“找回消失的提交”。这一页的操作都在浏览器里，刷新会从出发前重新开始。[打开练习](https://ttkk-tk.github.io/BranchGlass/recovery/index.html)

## 自己找一次

1. **先看草稿。** 在“当前工作区”看 `radio.txt`。频道和呼号在最近的提交里，“更换电池”只写在工作区。
2. **模拟回退。** 点“模拟回退两次提交”。现在 `main` 停在北坡版，普通分支图只剩两个提交。勾选“图中也显示 HEAD 记录里的提交”，还能看到另外两个。
3. **翻移动记录。** 点 reset 之前的一条记录。看右侧快照，确认路线里有“松亭避雨点”，电台文件里有“频道：3”和“呼号：青瓦”。点“在此建立 rescue-route”。
4. **核对工作区。** 切到 `rescue-route`，点“核对两份文件”。两次提交都回来了，“更换电池”仍然缺席。可以切回 `main`，对照两个分支；也可以撤销建分支，试试只保住较早的避雨点提交。

## 为什么同一个序号会变

这里的 `HEAD` 表示当前检出的分支或提交。`HEAD@{1}` 表示 HEAD 上一次所在的位置。它会随着新的移动记录改变，提交本身的编号保持固定。[Git 对修订名称的定义](https://git-scm.com/docs/gitrevisions)

| 刚做完的操作 | HEAD 当前在哪个提交 | `HEAD@{1}` 指向哪里 |
| --- | --- | --- |
| 从最新提交回退两步 | 北坡版 `b0a3db2` | 电台版 `fd5f8be` |
| 从电台版建立 `rescue-route` | 北坡版 `b0a3db2` | 电台版 `fd5f8be` |
| 切到 `rescue-route` | 电台版 `fd5f8be` | 北坡版 `b0a3db2` |

最后一行里，原来那个“提交电台文件”的记录变成 `HEAD@{2}`。建立分支会记录新分支自己的起点，HEAD 还在原地；切换分支才会给这里展示的 HEAD 日志再添一行。[Git 对 reflog 的说明](https://git-scm.com/docs/git-reflog)

## 文件能找回到哪一步

真实 Git 的 hard reset 会把当前分支、暂存区和已跟踪的工作文件一起退到所选版本。这个例子里，两次提交的内容仍能通过本机的 HEAD 记录找到；那行未提交的草稿没有进入任何一份提交快照。页面的“撤销”可以让整个模拟练习返回上一步，包括草稿和记录序号。[Git reset 文档](https://git-scm.com/docs/git-reset)

reflog 保存在本地。重新克隆仓库拿不到另一份工作区的 HEAD 移动记录。Git 清理记录时通常使用 90 天期限；对从当前分支顶点到不了的旧记录，默认期限为 30 天。实际值受仓库配置和何时执行清理影响。给找到的提交建立分支后，Git 可以从这个分支名找到它和它的父提交。[Git 对过期条件的说明](https://git-scm.com/docs/git-reflog)

## 复核

```sh
node --test tests/recovery.test.mjs
node tools/recovery-browser.mjs
```

第一个命令需要 Git。测试为四个提交固定文件、作者和时间，在随机新建的临时目录初始化 SHA-1 仓库，再逐项对照全部提交编号、移动记录、分支可达范围、暂存区和工作区。它先确认原生 Git 的仓库根目录就是这次新建的位置，才会重演回退。

第二个命令需要 Playwright 和 Chromium，默认自行启动本地网页。已有服务可用 `BRANCHGLASS_TEST_URL` 指定；独立的浏览器程序和 Playwright 安装可通过 `BROWSER_BIN`、`PLAYWRIGHT_MODULE` 指定。设置 `BRANCHGLASS_SCREENSHOT_DIR` 后会留下桌面和手机视口的实际截图。
