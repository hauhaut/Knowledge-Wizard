**![][image1]**

**Brass Lantern synthesiser hardware notes**  
**Written by Wren Ashdown during the development of Cadence 3**  
Version 2.1

**Foreword**

This is the first of a series of documents about [Cadence 3](https://demos.example/prod.php?which=4412) and its development.

This document specifically contains what I figured out about the Brass Lantern hardware during the course of 3 years. Nearly all of this has been through running my own tests and guesswork, some information was gathered from the web and from discussions with others (I tried to cite everything correctly).

I did not include information that is well documented elsewhere (e.g. how the processors behave).

I hope this will be helpful for emulator and sequencer developers. And please fix your emulators, even for not so obvious issues (e.g. clock drift)\! My playback routine relies on the sound chip getting delayed for memory accesses and plays notes too fast and distorted when it’s off, just using a default value of 2.7 should already do the trick here.

Regarding all the mixer tricks used, these are of different complexities. Some (half-rate mode) are probably just a few lines of code, others (the debug register) maybe 80 lines of code; the most difficult thing to get right will probably be the chorus sweeps, they require exact buffer and latch timing, otherwise they will break. Also, when debugging Cadence 3 effects, please ensure that the clock is still running properly, if it isn’t the chip might as well be reading around in the shadow memory area and thus causing lots of stalls, breaking effects. At least that happened to me many times during development when I accidentally broke things.

I need to thank all those people who pointed out that there is something (“\$a0004 does odd things”) and spawned my interest to dig deeper, and those who encouraged me with their claims of something being impossible ;)

The biggest part of this document describes the mixer since that’s what I spent most time on. Since all other parts are so much smaller I put them first.

If you find anything wrong or have questions just post a message on [the lantern forum](%20http://forum.example/viewtopic.php?f=22&t=2604) or in \#cadence on chat.example.

Happy coding\!

![][image2]

![][image3]  

[image1]: <data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAjYAAAC9CAYAAACgXjcHAAAV>

[image2]: <data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAloAAACXCAYAAADNsvWpAACA>

[image3]: <data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAloAAACXCAYAAADNsvWpAACA>
