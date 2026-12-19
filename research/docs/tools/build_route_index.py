"""Run from repo root to refresh the static Flask route list."""
import ast
from pathlib import Path

root = Path("webgis_backend")
rows = []
for path in [root / "app.py", *sorted((root / "modules").glob("*.py"))]:
    tree = ast.parse(path.read_text(encoding="utf-8-sig"))
    prefixes = {"app": ""}
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call) and ast.unparse(node.value.func) == "Blueprint":
            prefixes[ast.unparse(node.targets[0])] = next((ast.literal_eval(k.value) for k in node.value.keywords if k.arg == "url_prefix"), "")
    for fn in ast.walk(tree):
        if not isinstance(fn, ast.FunctionDef):
            continue
        for dec in fn.decorator_list:
            if not isinstance(dec, ast.Call) or not isinstance(dec.func, ast.Attribute) or dec.func.attr not in ("route", "get", "post", "put", "delete", "patch"):
                continue
            url = prefixes[ast.unparse(dec.func.value)] + ast.literal_eval(dec.args[0])
            methods = next((", ".join(ast.literal_eval(k.value)) for k in dec.keywords if k.arg == "methods"), "GET" if dec.func.attr == "route" else dec.func.attr.upper())
            rows.append(f"| `{url}` | {methods} | [{path.name} L{fn.lineno}](../../{path.as_posix()}#L{fn.lineno}) | `{fn.name}` |")
header = f"""# Flask 路由索引

[返回项目导览](项目导览.md) · 共 {len(rows)} 条装饰器声明，含页面与资源。未展开自动生成的 HEAD、OPTIONS 或框架内置路由。权限与参数请查看处理函数及其装饰器。

| 路径 | 方法 | 源码 | 函数 |
|---|---|---|---|
"""
Path("research/docs/路由索引.md").write_text(header + "\n".join(sorted(rows)) + "\n", encoding="utf-8")
print(len(rows))
