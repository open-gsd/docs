# Mintlify Starter Kit

Use the starter kit to get your docs deployed and ready to customize.

Click the green **Use this template** button at the top of this repo to copy the Mintlify starter kit. The starter kit contains examples with

- Guide pages
- Navigation
- Customizations
- API reference pages
- Use of popular components

**[Follow the full quickstart guide](https://starter.mintlify.com/quickstart)**

## AI-assisted writing

Set up your AI coding tool to work with Mintlify:

```bash
npx skills add https://mintlify.com/docs
```

This command installs Mintlify's documentation skill for your configured AI tools like Claude Code, Cursor, Windsurf, and others. The skill includes component reference, writing standards, and workflow guidance.

See the [AI tools guides](/ai-tools) for tool-specific setup.

## Development

Install the [Mintlify CLI](https://www.npmjs.com/package/mint) to preview your documentation changes locally. To install, use the following command:

```
npm i -g mint
```

Run the following command at the root of your documentation, where your `docs.json` is located:

```
mint dev
```

View your local preview at `http://localhost:3000`.

## GSD Core pages are generated

Do not edit the pages under `core/` here. They are built from [`docs/` in open-gsd/gsd-core](https://github.com/open-gsd/gsd-core/tree/next/docs), and the next run overwrites a change made here. Edit the page there; it reaches this site with the next GSD Core release.

Two pages are the exception: `core/introduction.mdx` and `core/quickstart.mdx` are written by hand in this repository. Do not add other pages under `core/`, and leave the "Generated from" comment in the generated ones: the export refuses a page without it, and the sync stops until that is repaired.

The workflow [Sync GSD Core docs](.github/workflows/sync-gsd-core-docs.yml) runs every day. It exports the docs of the latest release (the `main` branch of gsd-core), checks every page, and commits the result to `main`. It writes the generated pages, `core/navigation.json` (the menu of the GSD Core tab) and `core/redirects.json` (old addresses), and nothing else. To run it at once, open **Actions**, choose **Sync GSD Core docs** and click **Run workflow**.

If a run fails, the site keeps its current pages. The log names the page that was refused. GitHub pauses scheduled workflows in a repository that has had no commit for 60 days; it can be switched on again in the same place.

## Publishing changes

Install our GitHub app from your [dashboard](https://dashboard.mintlify.com/settings/organization/github-app) to propagate changes from your repo to your deployment. Changes are deployed to production automatically after pushing to the default branch.

## Need help?

### Troubleshooting

- If your dev environment isn't running: Run `mint update` to ensure you have the most recent version of the CLI.
- If a page loads as a 404: Make sure you are running in a folder with a valid `docs.json`.

### Resources
- [Mintlify documentation](https://mintlify.com/docs)
