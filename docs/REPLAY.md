# 在终端回放一次练习

在浏览器版 BranchGlass 导出会话 JSON 后，可以在终端检查任一步。回放工具使用同一套 Git 教学模型，只读本地文件或标准输入。需要 Node.js 20 或更高版本。

```sh
node tools/replay.mjs session.json
node tools/replay.mjs session.json --at 0 --format json
node tools/replay.mjs session.json --at 3 --format commands
node tools/replay.mjs session.json --format dot
```

第一条命令显示当前分支、HEAD、提交数和三组文件路径：已暂存、有改动、仍有冲突。默认回到导出时停留的位置。如果导出前做过撤销，仍可用 `--at` 查看可重做的步骤。第 0 步是初始提交，最后一步的编号等于会话里的操作总数。

| 输出方式 | 可以看到什么 |
| --- | --- |
| `summary` | 适合直接阅读的当前状态，默认选项。 |
| `json` | 步骤编号、分支及其指向、当前提交、状态列表和待完成的合并信息。 |
| `commands` | 从开头到选定步骤的 Git 命令对照。编辑、删除工作文件和手动解冲突用注释表示。 |
| `dot` | 可供 Graphviz 渲染的提交图。双框是当前提交，实线连接第一父提交，虚线连接合并的另一父提交。 |

例如，在“只提交已经选好的修改”练习里暂存 `路线.txt`，再修改同一个文件。此时该文件会同时出现在 `staged` 和 `unstaged` 里：前者是已经选好的版本，后者是之后的编辑。

## 从标准输入读取

```sh
cat session.json | node tools/replay.mjs --format json -
```

在 PowerShell 中可以使用：

```powershell
Get-Content -LiteralPath .\session.json -Raw -Encoding UTF8 | node tools/replay.mjs --format json -
```

Node 可以直接按 UTF-8 读取中文文件名和内容；也支持带 BOM 的 UTF-16LE 输入。需避免旧版 PowerShell 文本管道重新编码时，可直接把文件名传给 `replay.mjs`。

## 命令和提交图怎么用

命令对照使用 POSIX shell 的单引号规则，适合在 Git Bash 等终端里阅读。路径以字面值传给 Git，文件正文不会写进命令。回放工具自身不会执行这些命令，也不会创建、修改或删除真实仓库里的文件。

这份对照用于解释练习步骤。第 0 步的文件和初始提交已由教学模型创建；工作区编辑、手动解决冲突和模型内的撤销都需要结合练习理解。真实 Git 可以自动合并一个文件内互不重叠的修改，教学模型会让你选取文件版本。更多行为差异见 [MODEL.md](MODEL.md)。

如果已安装 Graphviz，可以直接把 DOT 输出送去渲染：

```sh
node tools/replay.mjs session.json --format dot | dot -Tsvg -o history.svg
```

`history.svg` 由 Graphviz 写出。回放程序把报告写到标准输出，错误写到标准错误并返回退出码 1。报告会列出练习内的文件名、分支名和提交消息；会话文件本身还包含初始文件和编辑过的正文，分享时可先检查这些文字。
