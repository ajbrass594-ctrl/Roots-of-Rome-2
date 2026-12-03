# Roots of Rome

A first-person 3D Latin root word adventure for 7th grade. Students get a random Roman role, walk through ancient Rome, help people by figuring out Latin roots, collect tesserae and clues, and catch the person who stole the city's water. The game ends with a 10-question Final Exam.

## Two ways to use it

### 1. Just the game file (no setup)
`public/index.html` is the whole game in one file. Open it in Google Chrome and play. Students type their name and class period. At the end they click **Copy my results** and paste them into Google Classroom, or click **Save as file**.

To give it to students, post the file in Google Classroom. They download it and open it in Chrome.

### 2. With class codes and a live dashboard (Render)
This adds class codes, a live teacher dashboard, classmates who can see each other in the world, the class-wide Aqueduct meter, and a CSV of results.

1. Upload these files to a GitHub repository: `server.js`, `package.json`, `render.yaml`, and the `public` folder with `index.html` and `teacher.html`.
2. In Render, choose **New → Web Service** and pick the repository. Use build command `npm install`, start command `node server.js`, and the Free plan.
3. The student page is your Render address. The teacher dashboard is the same address with `/teacher` on the end.

## Controls
`W A S D` or arrow keys to walk, the mouse to look, `Shift` to run, `E` to talk, `M` for the map, `C` for the Codex, `R` to go back to the start, and `Esc` to free the mouse. The ⚙️ button switches the graphics between Pretty, Balanced and Fast. The game also switches down by itself if a computer is slow.

## Editing the story
Open `index.html` in a text editor. Near the top, the block marked **GAME STORY** has all the roots, roles and story text. In each challenge, the first answer is the correct one, because the game shuffles the answers on screen.

3D engine: three.js (MIT license), included in the file.
