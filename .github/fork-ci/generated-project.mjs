import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const [stackVersion, projectType, springBootVersion] = process.argv.slice(2);
const stack = `${stackVersion} ${projectType}`;
if (!["5.1 boot", "4.3 boot", "4.3 war"].includes(stack)
    || (springBootVersion !== undefined && (stack !== "5.1 boot" || !["4.1.4", "4.2.1"].includes(springBootVersion)))) {
  throw new Error("Usage: node .github/fork-ci/generated-project.mjs <5.1 boot [4.1.4 | 4.2.1] | 4.3 boot | 4.3 war>");
}

const projectName = "board-app";
const client = new Client({ name: "generated-project-ci", version: "1.0.0" });

async function generate(name, args) {
  console.log(`[${stack}] ${name}: ${args.entityName}`);
  const result = await client.callTool({ name, arguments: { ...args, withAttachment: false } });
  if (result.isError) {
    throw new Error(`${name}: ${result.content.map((item) => item.text).join("\n")}`);
  }
}

async function scaffold(outputPath, projectPath) {
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [join(import.meta.dirname, "../../build/index.js")],
    }));
    await generate("egov_scaffold_project", {
      outputPath, projectName, stackVersion, projectType, springBootVersion,
      packageName: "egovframework.example.board",
      entityName: "Board",
      ddl: `CREATE TABLE BOARD (
        BOARD_ID VARCHAR(20) NOT NULL PRIMARY KEY,
        TITLE VARCHAR(200) NOT NULL,
        AUTHOR VARCHAR2(20 CHAR) DEFAULT 'O''Brien',
        PRICE NUMBER (12, 2),
        OPENED_ON DATE,
        POSTED_AT DATETIME,
        CREATED_AT TIMESTAMP
      )`,
    });
    await generate("egov_add_entity", {
      projectPath,
      packageName: "egovframework.example.article",
      entityName: "Article",
      ddl: `CREATE TABLE ARTICLE (
        ARTICLE_ID VARCHAR(20) NOT NULL PRIMARY KEY,
        BOARD_ID VARCHAR(20) NOT NULL,
        RELATED_BOARD_ID VARCHAR(20),
        TITLE VARCHAR(200) NOT NULL,
        POSTED_AT DATETIME,
        PUBLISHED_ON DATE,
        EDITED_AT TIMESTAMP,
        FOREIGN KEY (BOARD_ID) REFERENCES BOARD (BOARD_ID),
        FOREIGN KEY (RELATED_BOARD_ID) REFERENCES BOARD (BOARD_ID)
      )`,
    });
  } finally {
    await client.close();
  }
}

function compile(projectPath) {
  const seed = readFileSync(join(projectPath, "src/main/resources/db/boarddb.sql"), "utf8");
  assert.match(seed, /AUTHOR\s+VARCHAR\(20\) DEFAULT 'O''Brien'/);
  assert.match(seed, /PRICE\s+NUMERIC\(12,2\)/);
  const controller = readFileSync(join(projectPath,
    "src/main/java/egovframework/example/article/web/EgovArticleController.java"), "utf8");
  assert.match(controller, /registerCustomEditor\(String\.class, "relatedBoardId",/);
  assert.doesNotMatch(controller, /registerCustomEditor\(String\.class, "boardId",/);
  const pom = readFileSync(join(projectPath, "pom.xml"), "utf8");
  const packaging = projectType === "boot" ? "jar" : "war";
  assert.ok(pom.includes(`<packaging>${packaging}</packaging>`), `Expected ${stack} to produce a ${packaging} project`);
  if (springBootVersion) {
    assert.ok(pom.includes(`<version>${springBootVersion}</version>`), `Expected Spring Boot ${springBootVersion}`);
  }
  const goals = springBootVersion ? ["-DfailIfNoTests=true", "verify"] : ["compile"];
  execFileSync("mvn", ["-B", "-ntp", "-V", ...goals], { cwd: projectPath, stdio: "inherit" });

  // A successful Maven invocation alone doesn't guarantee both entities were compiled.
  const java = stackVersion === "5.1" ? 17 : 8;
  for (const entity of ["Board", "Article"]) {
    const dir = join(projectPath, "target/classes/egovframework/example", entity.toLowerCase(), "service");
    for (const type of [`${entity}VO`, `Egov${entity}Service`, `impl/Egov${entity}ServiceImpl`, `impl/${entity}Mapper`]) {
      const bytecode = readFileSync(join(dir, `${type}.class`));
      const major = bytecode.readUInt16BE(6);
      assert.equal(major, java + 44, `${type} must target Java ${java}, got class version ${major}`);
    }
    console.log(`[${stack}] Verified ${entity} VO, Service, ServiceImpl and Mapper (Java ${java})`);
  }
}

const outputPath = mkdtempSync(join(tmpdir(), "egov-codegen-"));
try {
  const projectPath = join(outputPath, projectName);
  await scaffold(outputPath, projectPath);
  compile(projectPath);
} finally {
  rmSync(outputPath, { recursive: true, force: true });
}
