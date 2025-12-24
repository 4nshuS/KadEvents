const { Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits } = require('discord.js');
const mongoose = require('mongoose');
require('dotenv').config();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ]
});

// MongoDB Schema
const giveawaySchema = new mongoose.Schema({
  messageId: String,
  channelId: String,
  guildId: String,
  prize: String,
  winners: Number,
  endTime: Date,
  entries: [String],
  hostId: String,
  ended: { type: Boolean, default: false }
});

const Giveaway = mongoose.model('Giveaway', giveawaySchema);

// Config
const REQUIRED_ROLE_ID = '1450330044084785190';
const ADMIN_USER_IDS = ['926287842865459210', '397228483442376704'];

// Parse duration string (e.g., "1d 2h 30m" or "2h" or "30m")
function parseDuration(durationStr) {
  const regex = /(\d+)\s*([dhm])/gi;
  let totalMinutes = 0;
  let match;

  while ((match = regex.exec(durationStr)) !== null) {
    const value = parseInt(match[1]);
    const unit = match[2].toLowerCase();

    switch(unit) {
      case 'd':
        totalMinutes += value * 24 * 60;
        break;
      case 'h':
        totalMinutes += value * 60;
        break;
      case 'm':
        totalMinutes += value;
        break;
    }
  }

  return totalMinutes || null;
}

// Update giveaway embed with current entries
async function updateGiveawayEmbed(giveaway, message) {
  const endTime = new Date(giveaway.endTime);
  
  const embed = new EmbedBuilder()
    .setTitle('GIVEAWAY')
    .setDescription(
      `**Prize:** ${giveaway.prize}\n` +
      `**Winners:** ${giveaway.winners}\n` +
      `**Entries:** ${giveaway.entries.length}\n` +
      `**Ends:** <t:${Math.floor(endTime.getTime() / 1000)}:R>`
    )
    .setColor('#5d00d3')
    .setFooter({ text: `Hosted by ${message.guild.members.cache.get(giveaway.hostId)?.user.tag || 'Unknown'}` })
    .setTimestamp(endTime);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`join_${message.id}`)
      .setLabel('Join Giveaway')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`end_${message.id}`)
      .setLabel('End Now')
      .setStyle(ButtonStyle.Danger)
  );

  await message.edit({ embeds: [embed], components: [row] });
}

// Connect to MongoDB
mongoose.connect(process.env.MONGO_URI)
  .then(() => console.log('Connected to MongoDB'))
  .catch(err => console.error('MongoDB connection error:', err));

client.once('ready', async () => {
  console.log(`Bot is online as ${client.user.tag}`);
  
  // Check for active giveaways on startup
  const activeGiveaways = await Giveaway.find({ ended: false });
  
  for (const giveaway of activeGiveaways) {
    const timeLeft = giveaway.endTime.getTime() - Date.now();
    
    if (timeLeft <= 0) {
      // Giveaway should have ended already
      try {
        const channel = await client.channels.fetch(giveaway.channelId);
        await endGiveaway(giveaway, channel);
        console.log(`Ended overdue giveaway: ${giveaway.prize}`);
      } catch (err) {
        console.error(`Failed to end giveaway ${giveaway.messageId}:`, err);
      }
    } else {
      // Schedule the remaining time
      setTimeout(async () => {
        try {
          const channel = await client.channels.fetch(giveaway.channelId);
          const g = await Giveaway.findOne({ messageId: giveaway.messageId });
          if (g && !g.ended) {
            await endGiveaway(g, channel);
            console.log(`Scheduled giveaway ended: ${g.prize}`);
          }
        } catch (err) {
          console.error(`Failed to end scheduled giveaway:`, err);
        }
      }, timeLeft);
      
      console.log(`Rescheduled giveaway: ${giveaway.prize} (ends in ${Math.round(timeLeft / 60000)} minutes)`);
    }
  }
});

// Slash command handler
client.on('interactionCreate', async interaction => {
  if (!interaction.isChatInputCommand() && !interaction.isButton()) return;

  // Button interactions
  if (interaction.isButton()) {
    const [action, giveawayId] = interaction.customId.split('_');

    if (action === 'join') {
      const giveaway = await Giveaway.findOne({ messageId: giveawayId });
      
      if (!giveaway) {
        return interaction.reply({ content: 'Giveaway not found!', ephemeral: true });
      }

      if (giveaway.ended) {
        return interaction.reply({ content: 'This giveaway has ended!', ephemeral: true });
      }

      if (giveaway.entries.includes(interaction.user.id)) {
        const leaveButton = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`leave_${giveawayId}`)
            .setLabel('Leave Giveaway')
            .setStyle(ButtonStyle.Danger)
        );

        return interaction.reply({
          content: 'You are already entered in this giveaway!',
          components: [leaveButton],
          ephemeral: true
        });
      }

      giveaway.entries.push(interaction.user.id);
      await giveaway.save();

      // Update the embed to show new entry count
      try {
        const message = await interaction.channel.messages.fetch(giveawayId);
        await updateGiveawayEmbed(giveaway, message);
      } catch (err) {
        console.error('Failed to update embed:', err);
      }

      return interaction.reply({
        content: 'You have successfully entered the giveaway!',
        ephemeral: true
      });
    }

    if (action === 'leave') {
      const giveaway = await Giveaway.findOne({ messageId: giveawayId });
      
      if (!giveaway) {
        return interaction.reply({ content: 'Giveaway not found!', ephemeral: true });
      }

      const index = giveaway.entries.indexOf(interaction.user.id);
      if (index === -1) {
        return interaction.reply({ content: 'You are not in this giveaway!', ephemeral: true });
      }

      giveaway.entries.splice(index, 1);
      await giveaway.save();

      // Update the embed to show new entry count
      try {
        const message = await interaction.channel.messages.fetch(giveawayId);
        await updateGiveawayEmbed(giveaway, message);
      } catch (err) {
        console.error('Failed to update embed:', err);
      }

      return interaction.reply({
        content: 'You have left the giveaway.',
        ephemeral: true
      });
    }

    if (action === 'end') {
      if (!ADMIN_USER_IDS.includes(interaction.user.id)) {
        return interaction.reply({
          content: 'You do not have permission to end giveaways!',
          ephemeral: true
        });
      }

      const giveaway = await Giveaway.findOne({ messageId: giveawayId });
      
      if (!giveaway) {
        return interaction.reply({ content: 'Giveaway not found!', ephemeral: true });
      }

      if (giveaway.ended) {
        return interaction.reply({ content: 'This giveaway has already ended!', ephemeral: true });
      }

      await endGiveaway(giveaway, interaction.channel);
      return interaction.reply({ content: 'Giveaway ended!', ephemeral: true });
    }
  }

  // Slash commands
  if (interaction.commandName === 'gstart') {
    const member = await interaction.guild.members.fetch(interaction.user.id);
    
    if (!member.roles.cache.has(REQUIRED_ROLE_ID)) {
      return interaction.reply({
        content: 'You do not have the required role to start giveaways!',
        ephemeral: true
      });
    }

    const prize = interaction.options.getString('prize');
    const winners = interaction.options.getInteger('winners');
    const durationStr = interaction.options.getString('duration');

    const durationMinutes = parseDuration(durationStr);
    
    if (!durationMinutes) {
      return interaction.reply({
        content: 'Invalid duration format! Use format like: `1d 2h 30m` or `2h` or `30m`\n**Examples:**\n• `30m` = 30 minutes\n• `2h` = 2 hours\n• `1d` = 1 day\n• `1d 12h` = 1 day and 12 hours',
        ephemeral: true
      });
    }

    const endTime = new Date(Date.now() + durationMinutes * 60000);

    const embed = new EmbedBuilder()
      .setTitle('GIVEAWAY')
      .setDescription(
        `**Prize:** ${prize}\n` +
        `**Winners:** ${winners}\n` +
        `**Entries:** 0\n` +
        `**Ends:** <t:${Math.floor(endTime.getTime() / 1000)}:R>`
      )
      .setColor('#5d00d3')
      .setFooter({ text: `Hosted by ${interaction.user.tag}`, iconURL: interaction.user.displayAvatarURL() })
      .setTimestamp(endTime);

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('join_pending')
        .setLabel('Join Giveaway')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId('end_pending')
        .setLabel('End Now')
        .setStyle(ButtonStyle.Danger)
    );

    const message = await interaction.reply({
      embeds: [embed],
      components: [row],
      fetchReply: true
    });

    // Update button IDs with message ID
    const updatedRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`join_${message.id}`)
        .setLabel('Join Giveaway')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`end_${message.id}`)
        .setLabel('End Now')
        .setStyle(ButtonStyle.Danger)
    );

    await message.edit({ components: [updatedRow] });

    // Save to database
    const giveaway = new Giveaway({
      messageId: message.id,
      channelId: interaction.channel.id,
      guildId: interaction.guild.id,
      prize,
      winners,
      endTime,
      entries: [],
      hostId: interaction.user.id,
      ended: false
    });

    await giveaway.save();

    // Schedule auto-end
    setTimeout(async () => {
      const g = await Giveaway.findOne({ messageId: message.id });
      if (g && !g.ended) {
        const channel = await client.channels.fetch(g.channelId);
        await endGiveaway(g, channel);
      }
    }, durationMinutes * 60000);
  }
});

async function endGiveaway(giveaway, channel) {
  giveaway.ended = true;
  await giveaway.save();

  const message = await channel.messages.fetch(giveaway.messageId);
  
  let winnerText = '';
  if (giveaway.entries.length === 0) {
    winnerText = 'No valid entries!';
  } else {
    const winnersCount = Math.min(giveaway.winners, giveaway.entries.length);
    const selectedWinners = [];
    const entriesCopy = [...giveaway.entries];

    for (let i = 0; i < winnersCount; i++) {
      const randomIndex = Math.floor(Math.random() * entriesCopy.length);
      selectedWinners.push(entriesCopy[randomIndex]);
      entriesCopy.splice(randomIndex, 1);
    }

    winnerText = selectedWinners.map(id => `<@${id}>`).join(', ');
  }

  const endEmbed = new EmbedBuilder()
    .setTitle('GIVEAWAY ENDED')
    .setDescription(
      `**Prize:** ${giveaway.prize}\n` +
      `**Winners:** ${winnerText}\n` +
      `**Total Entries:** ${giveaway.entries.length}`
    )
    .setColor('#5d00d3')
    .setFooter({ text: 'Giveaway ended' })
    .setTimestamp();

  await message.edit({
    embeds: [endEmbed],
    components: []
  });

  if (giveaway.entries.length > 0) {
    await channel.send(`Congratulations ${winnerText}! You won **${giveaway.prize}**!`);
  }
}

// Register slash commands (run this once)
if (process.argv[2] === 'register') {
  const { REST, Routes } = require('discord.js');
  const rest = new REST().setToken(process.env.DISCORD_TOKEN);

  const commands = [
    {
      name: 'gstart',
      description: 'Start a giveaway',
      options: [
        {
          name: 'prize',
          type: 3,
          description: 'What is the prize?',
          required: true
        },
        {
          name: 'winners',
          type: 4,
          description: 'Number of winners',
          required: true
        },
        {
          name: 'duration',
          type: 3,
          description: 'Duration (e.g., 30m, 2h, 1d, 1d 12h 30m)',
          required: true
        }
      ]
    }
  ];

  (async () => {
    try {
      console.log('Registering slash commands...');
      // For guild-specific (instant updates), uncomment and add GUILD_ID to .env:
      // await rest.put(
      //   Routes.applicationGuildCommands(process.env.CLIENT_ID, process.env.GUILD_ID),
      //   { body: commands }
      // );
      
      // For global commands (can take up to 1 hour):
      await rest.put(
        Routes.applicationCommands(process.env.CLIENT_ID),
        { body: commands }
      );
      console.log('Commands registered!');
      process.exit(0);
    } catch (error) {
      console.error(error);
      process.exit(1);
    }
  })();
} else {
  client.login(process.env.DISCORD_TOKEN);
}