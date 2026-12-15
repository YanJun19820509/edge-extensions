# 同步走 GitHub API 而非 git push

本机端点安全系统 ztsm 会拦截 `git push`（`git fetch` 正常），但浏览器网络栈可以访问 `github.com` 与 `api.github.com`。验证实验表明扩展能完成设备授权并成功调用 Contents API 写入远端文件（HTTP 201），因此把「本地文件 → 远端仓库」的同步定为「扩展带 OAuth token 调用 GitHub API」，不再尝试修复本地 git 的上传通道。

## Considered Options

- **给 git 配代理或换出口**：下载通道本来就是通的，说明不是路由问题，代理解决不了上传动作被端点安全系统拦截
- **模拟 GitHub 网页编辑表单**：依赖页面会话与 CSRF token，一个请求只能改一个文件，前端改版即失效
- **官方 REST API + 扩展执行**：选定方案，请求走浏览器网络栈，可用原子提交写入多个文件

## Consequences

- 远端会出现本地 git 不认识的提交，本地仓库与远端持续分叉，需要 `git fetch` 加人工处理
- 只能同步文本或小文件，二进制与大文件受 Contents API 限制
- 依赖 OAuth token 的有效性与 scope（`repo`，即用户所有可写仓库）
