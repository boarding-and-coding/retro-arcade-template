Box art you add by hand. Name each file after the ROM, inside a folder named after its system folder:

    metadata/art/<system folder>/<ROM file name without extension>.png   (or .jpg / .webp)
    metadata/art/snes/Chrono Trigger (USA).png

`node functions/import-gamelists.js my-arcade-dev` uploads new or changed files to the bucket
and uses them instead of any scraped or libretro art.
