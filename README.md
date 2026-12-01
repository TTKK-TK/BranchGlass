# BranchGlass · 分支实验台

在一个浏览器标签页里练习 Git。工作区、暂存区、提交记录和分支都可见，随时可以撤销。练习用的文件只存在模拟仓库里。

**[进入分支实验台](https://ttkk-tk.github.io/BranchGlass/)**　·　[模型与真实 Git 的对应关系](docs/MODEL.md)　·　[在终端回放进度](docs/REPLAY.md)

![Git 合并练习完成后的双亲节点和文件差异](docs/practice.jpg)

### 第一遍怎么玩

打开默认的「两条分支改了同一行」。主分支把集合地点改成图书馆，采风分支改成操场。点 **合并 field-trip**，比较两边的内容，选定地点后提交。新节点有两条父线，点任一父提交都可以回看原来的安排。

| 练习 | 可以核对的现象 |
| --- | --- |
| 两条分支改了同一行 | 冲突出现时图还没新增合并提交，解决并提交后出现双亲节点。 |
| 只提交已经选好的修改 | 两份文件都改了，只暂存路线。提交后，另一份修改仍留在工作区。 |
| 让主分支追上新路线 | 两个分支的标签落到同一节点，提交总数相同。 |
| 自由实验 | 自建文件和分支，导出 JSON 后，可在浏览器或终端回放每一步。 |
| [二分排错](https://ttkk-tk.github.io/BranchGlass/bisect/index.html) | 根据真实提交快照测试 30 元订单的运费，观察 8 个可能出错的版本怎样缩小到 1 个。候选分数还用原生 Git 核对过。 |
| [找回消失的提交](https://ttkk-tk.github.io/BranchGlass/recovery/index.html) | 主分支回退两步后，用 HEAD 移动记录找到旧版本，给它建分支，再逐行核对避雨路线和电台清单。[练习说明](docs/RECOVERY.md) |

提交图支持鼠标和键盘。Tab 聚焦图中节点，左右键沿父子关系移动，Enter 打开详情。文件差异、提交说明和冲突处理都有文字控件，可在手机上使用。

### 在本机运行

需要 Node.js 20 或更新版本。仓库没有运行时 npm 依赖。

```sh
npm start
# 打开 http://127.0.0.1:4174
npm test
node tools/replay.mjs my-session.json --at 3 --format summary
```

测试会在临时目录用真正的 Git 对照暂存区、合并结果、父提交顺序和共同祖先。模型按整份文件识别冲突，实际 Git 可以按行自动合并。页面里的提交编号是模拟器内部的编号。

### English

**BranchGlass** is an interactive Git practice bench. Explore the commit DAG, inspect per-file diffs, resolve conflicts and replay your decisions. It runs locally in the browser and the terminal replay tool reads the same portable session format.
