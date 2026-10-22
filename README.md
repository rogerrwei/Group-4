# Group Four
One click Chrome extension for grouping tabs.

## Install (load unpacked)

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select the folder named **Group Four** (or **Group-4-main** if you unzipped the GitHub download) that contains `manifest.json`.
4. Do not pick the `.zip`, `Downloads`, `icons`, or a parent folder such as `Projects` or `Obsidian Vault` — Chrome will say the manifest is missing.
5. If an old Group Four card already shows that error, **Remove** it, then load the folder above.
6. Pin **Group Four** to the toolbar for one click access.

## How grouping works

Each tab is compared with every other tab by shared words from the title and the URL path, the same site, and a shared topic (School, Coding, Hackathon, Comics, and so on). Known sites count toward a topic even when titles share no words, so PlusPortals, Classroom and Pearson tabs land together. The most similar tabs are joined step by step into a few activities. A window keeps at most five activity groups on every click, and fewer when there are not that many real contexts. Later clicks use only the free slots and put overflow into the existing Misc group. Larger windows use broader buckets instead of more groups: related docs, mail, and pages join an activity when they share its topic or words, and everything else goes in one Misc group. Groups are named after the topic or a shared two-word phrase from titles, with counts, and collapse except the group that holds the active tab. Blocked or interstitial pages inherit the destination site from the URL when it is present. GitHub and LinkedIn are not topics by themselves, and a Devpost profile is not treated as a hackathon. Inside a group, tabs are ordered by type (largest block first) and then by similar titles.

Common words, Gmail/Workspace title chrome, error-page words like "Access Denied", and your own name are ignored. School-looking email domains (`student.` or `.edu`) count toward School. Your name is learned locally from email addresses in open tab titles and saved in the extension's storage. Everything runs on your computer.

`node bench/run.js` scores the sorter against hand-made reference groupings in `bench/fixtures/`. Those references still expect Docs, Gmail, YouTube, and Chat as their own groups, so the score is lower now that those types only join an activity when they match it. Chats and empty inboxes stay in Misc.


## Use

Click the toolbar icon to group tabs in the current window, or press **Alt/Control+Shift+G**. Right-click the icon and choose **Grouping mode**:

- **Only ungrouped tabs** (default) — leave existing activity groups alone; new groups use only free slots, and overflow goes to Misc
- **Regroup all tabs** — ungroup first, then group from scratch
- **Keep and adjust groups** — fold matching new tabs into existing groups, then fill leftover slots

Pinned tabs skipped
Border color of the icon shows green if it works, red if something failed, and grey if there are no tabs to group.

**Important** - When loading the unpacked extension, go inside the main folder, so you don't load a nested folder.
